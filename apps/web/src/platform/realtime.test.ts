import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@werft/contracts';
import { compareTasks } from './realtime.js';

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
