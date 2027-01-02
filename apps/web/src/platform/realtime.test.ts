import { describe, expect, it, vi } from 'vitest';
import type { TaskDto } from '@werft/contracts';
import { compareTasks, refreshCounts, refreshTaskReferences } from './realtime.js';

const task = (id: string, position: string, listId = 'l1') => ({ id, position, listId }) as TaskDto;

describe('compareTasks', () => {
  it('sorts positions by byte-wise like the server (a1 < a1V < a2)', () => {
    const items = [task('3', 'a2'), task('2', 'a1V'), task('1', 'a1')].sort(compareTasks);
    expect(items.map((x) => x.position)).toEqual(['a1', 'a1V', 'a2']);
  });
  it('Capitals before lower case (COLLATE "C"), tie after ID', () => {
    const items = [task('b', 'a0'), task('a', 'a0'), task('c', 'Zz')].sort(compareTasks);
    expect(items.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('patchLive (Stage D, cause p13)', () => {
  it('does not overwrite a change by a simultaneous query', async () => {
    const { patchLive } = await import('./realtime.js');
    const { queryClient } = await import('./queries.js');
    const key = ['p', 'x', 'talk'] as const;
    let calls = 0;
    let release!: (v: { n: number }) => void;
    const fn = () => {
      calls++;
      return calls === 1 ? new Promise<{ n: number }>((r) => (release = r)) : Promise.resolve({ n: 1 });
    };
    const { QueryObserver } = await import('@tanstack/react-query');
    // as in the app: the display observes the counter, the first query is still running
    const unsubscribe = new QueryObserver(queryClient, { queryKey: key, queryFn: fn }).subscribe(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    patchLive<{ n: number }>(key, (old) => (old ? { n: old.n + 1 } : old));
    release({ n: 0 }); // old status from the current query
    await new Promise((r) => setTimeout(r, 20));
    unsubscribe();
    expect(queryClient.getQueryData(key)).toEqual({ n: 1 });
    expect(calls).toBe(2);
  });
});

describe('resuming a live project after a snapshot gap', () => {
  it('resubscribes once for shared observers and stops on revocation', async () => {
    const { Realtime } = await import('./realtime.js');
    const { queryClient, keys } = await import('./queries.js');
    const { QueryObserver } = await import('@tanstack/react-query');
    const scope = { type: 'project', id: 'gap-test' } as const;
    const rt = new Realtime();
    const sent: number[] = [];
    rt['send'] = message => { if (message.type === 'subscribe') sent.push(message.after); };
    const next: Array<(snapshot: { cursor: number }) => void> = [];
    const key = keys.snapshot(scope.id);
    queryClient.setQueryData(key, { cursor: 1 });
    const stop = new QueryObserver(queryClient, { queryKey: key, staleTime: Infinity,
      queryFn: () => new Promise<{ cursor: number }>(resolve => next.push(resolve)),
    }).subscribe(() => {});
    const first = rt.subscribe(scope, 1);
    const second = rt.subscribe(scope, 1);
    for (const cursor of [601, 1201]) {
      rt['handle']({ type: 'resync', scope });
      rt['handle']({ type: 'resync', scope });
      queryClient.setQueryData(key, { cursor: cursor - 1 });
      expect(next).toHaveLength(1);
      next.shift()!({ cursor });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(sent).toEqual([1, 601, 1201]);
    first();
    rt['handle']({ type: 'resync', scope });
    rt['handle']({ type: 'revoked', scope });
    next.shift()!({ cursor: 1801 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent).toEqual([1, 601, 1201]);
    stop();
    second();
  });
});

it('applies task frames in order and ignores duplicate cursors', async () => {
  const { Realtime } = await import('./realtime.js');
  const { queryClient, keys } = await import('./queries.js');
  const rt = new Realtime();
  const scope = { type: 'project', id: 'batch-test' } as const;
  const key = keys.task(scope.id, 'item');
  const stop = rt.subscribe(scope, 1);
  const event = (seq: number, version: number) => ({
    type: 'event' as const,
    event: { scope, seq, type: 'task.changed' as const, entityId: 'item', opId: null, actorId: null,
      createdAt: '2026-12-29T00:00:00Z', payload: { ...task('item', 'a1'), version } },
  });
  queryClient.setQueryData(key, { ...task('item', 'a1'), version: 1 });
  try {
    rt['handle']({ type: 'task-batch', items: [event(2, 2), event(3, 3), event(3, 99)] });
    expect(queryClient.getQueryData<TaskDto>(key)?.version).toBe(3);
    rt['handle'](event(4, 4));
    expect(queryClient.getQueryData<TaskDto>(key)?.version).toBe(4);
  } finally {
    stop();
    queryClient.clear();
  }
});

it('bounds reference and statistics refreshes per project without postponing continuous updates', async () => {
  const { queryClient } = await import('./queries.js');
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  const hits = (pid: string, kind: string) => invalidate.mock.calls.filter(([filters]) =>
    filters?.queryKey?.[1] === pid && filters.queryKey[2] === kind).length;
  vi.useFakeTimers();
  try {
    for (const id of ['one', 'two']) {
      refreshCounts(id);
      refreshTaskReferences(id);
    }
    for (let i = 0; i < 30; i++) {
      refreshCounts('one');
      refreshTaskReferences('one');
      vi.advanceTimersByTime(100);
    }
    expect(hits('one', 'links')).toBe(6);
    expect(hits('one', 'approvals')).toBe(6);
    expect(hits('two', 'approvals')).toBe(1);
    expect(hits('one', 'statistics')).toBe(1);
    expect(hits('two', 'statistics')).toBe(1);
    refreshCounts('one');
    vi.advanceTimersByTime(3000);
    expect(hits('one', 'statistics')).toBe(2);
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    invalidate.mockRestore();
  }
});

it('drops inactive preview data and rejects a late folder response on access changes', async () => {
  const { applyEvent } = await import('./realtime.js');
  const { queryClient } = await import('./queries.js');
  const keys = ['file', 'files', 'filetrash', 'filequery', 'file-preview'].map(k => ['p', 'withdrawal', k, 'id']);
  for (const key of keys) queryClient.setQueryData(key, { name: 'Private' });
  let release!: (v: string) => void;
  const late = queryClient.fetchQuery({ queryKey: keys[1]!, staleTime: 0,
    queryFn: () => new Promise<string>(resolve => { release = resolve; }) }).catch(() => undefined);
  applyEvent({ type: 'access.changed', scope: { type: 'project', id: 'withdrawal' } } as Parameters<typeof applyEvent>[0]);
  release('Private');
  await late;
  for (const key of keys) expect(queryClient.getQueryData(key)).toBeUndefined();
  queryClient.removeQueries({ queryKey: ['p', 'withdrawal'] });
});
