import { describe, expect, it } from 'vitest';
import type { TaskDto, TaskStatusDto } from '@werft/contracts';
import { ApiError } from './api.js';
import { applyOverlays, applyStatusOverlays, MAX_AGE_MS, Outbox, type OutboxDeps, type OutboxEntry } from './outbox.js';

/** Common “localStorage” and controllable time/timer for several tabs */
function world() {
  const store: { entries?: OutboxEntry[]; tabs?: Record<string, number> } = {};
  let now = 1_000_000;
  const timers: (() => void)[] = [];
  const sent: string[] = [];
  let respond: (e: OutboxEntry) => Promise<unknown> = async (e) => ({ ok: e.opId });
  const deps = (tab: string): OutboxDeps => ({
    send: (e) => {
      sent.push(e.opId);
      return respond(e);
    },
    load: () => (store.entries ? structuredClone(store.entries) : []),
    save: (l) => {
      store.entries = structuredClone(l);
      return true;
    },
    loadTabs: () => store.tabs,
    saveTabs: (t) => {
      store.tabs = t;
    },
    now: () => now,
    tab,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  return {
    store,
    sent,
    deps,
    timers,
    tick: (ms: number) => (now += ms),
    respondWith: (fn: (e: OutboxEntry) => Promise<unknown>) => (respond = fn),
    runTimers: async () => {
      const t = timers.splice(0);
      t.forEach((f) => f());
      await flush();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const offline = () => new ApiError(0, { code: 'internal', message: 'offline' });

function entry(opId: string, extra: Partial<OutboxEntry> = {}) {
  return { opId, kind: 'k', projectId: 'p', method: 'POST' as const, url: '/x', body: { opId }, ...extra };
}

function box(w: ReturnType<typeof world>, tab = 'A', user = 'u1') {
  const b = new Outbox(w.deps(tab));
  const done: string[] = [];
  const failed: string[] = [];
  b.register('k', {
    done: (e) => done.push(e.opId),
    fail: (e, err) => {
      failed.push(e.opId);
      if (err instanceof ApiError && err.code === 'version_conflict' && !e.opId.endsWith('-r')) return { opId: e.opId + '-r' };
    },
    expired: (e) => failed.push('expired:' + e.opId),
  });
  b.setUser(user);
  return { b, done, failed };
}

describe('Outbox', () => {
  it('sends even without registered action (module not yet loaded) – nothing is lost', async () => {
    const w = world();
    const { b } = box(w);
    await b.enqueue(entry('x', { kind: 'nicht-geladen' }));
    expect(w.sent).toEqual(['x']);
    expect(w.store.entries).toEqual([]);
  });
  it('sends consecutively in input order and removed confirmed entries', async () => {
    const w = world();
    const { b, done } = box(w);
    const p = Promise.all([b.enqueue(entry('1')), b.enqueue(entry('2')), b.enqueue(entry('3'))]);
    await p;
    expect(w.sent).toEqual(['1', '2', '3']);
    expect(done).toEqual(['1', '2', '3']);
    expect(w.store.entries).toEqual([]);
    expect(b.getStatus().pending).toBe(0);
  });

  it('Net away: Entry remains, waits and is resent with the same opId', async () => {
    const w = world();
    let down = true;
    w.respondWith(async (e) => {
      if (down) throw offline();
      return e.opId;
    });
    const { b } = box(w);
    const p = b.enqueue(entry('1'));
    await flush();
    expect(b.getStatus()).toEqual({ pending: 1, waiting: true });
    expect(w.store.entries).toHaveLength(1);
    await w.runTimers(); // Still offline
    down = false;
    await w.runTimers();
    await expect(p).resolves.toBe('1');
    expect(w.sent).toEqual(['1', '1', '1']);
    expect(b.getStatus()).toEqual({ pending: 0, waiting: false });
  });

  it('Survives reloading: a new basket in the same tab sends the saved entries', async () => {
    const w = world();
    w.respondWith(async () => {
      throw offline();
    });
    const { b } = box(w);
    void b.enqueue(entry('1')).catch(() => {});
    void b.enqueue(entry('2')).catch(() => {});
    await flush();
    w.respondWith(async (e) => e.opId);
    const reloaded = box(w); // same tab (sessionStorage) after reloading
    expect(reloaded.b.entries().map((e) => e.opId)).toEqual(['1', '2']);
    await flush();
    await flush();
    expect(reloaded.done).toEqual(['1', '2']);
    expect(w.store.entries).toEqual([]);
  });

  it('Rejection with replacement: re-set; without replacement: reject and report', async () => {
    const w = world();
    w.respondWith(async (e) => {
      if (e.opId === '1') throw new ApiError(409, { code: 'version_conflict', message: 'x' });
      if (e.opId === '2') throw new ApiError(422, { code: 'unprocessable', message: 'x' });
      return e.opId;
    });
    const { b, failed } = box(w);
    const a = b.enqueue(entry('1'));
    const c = b.enqueue(entry('2'));
    await expect(a).resolves.toBe('1-r');
    await expect(c).rejects.toBeInstanceOf(ApiError);
    expect(failed).toEqual(['1', '2']);
    expect(w.sent).toEqual(['1', '1-r', '2']);
  });

  it('Undoing before sending the change back', async () => {
    const w = world();
    w.respondWith(async () => {
      throw offline();
    });
    const { b } = box(w);
    void b.enqueue(entry('1')).catch(() => {});
    const p = b.enqueue(entry('2'));
    await flush();
    expect(b.cancel('2')).toBe(true);
    await expect(p).resolves.toBeUndefined();
    expect(b.entries().map((e) => e.opId)).toEqual(['1']);
  });

  it('does not send anything to another person; entries remain for the actual person', async () => {
    const w = world();
    w.respondWith(async () => {
      throw offline();
    });
    const { b } = box(w, 'A', 'u1');
    void b.enqueue(entry('1')).catch(() => {});
    await flush();
    w.respondWith(async (e) => e.opId);
    w.sent.length = 0;
    const other = box(w, 'A', 'u2');
    await flush();
    expect(w.sent).toEqual([]);
    expect(other.b.getStatus().pending).toBe(0);
    other.b.setUser('u1');
    await flush();
    expect(w.sent).toEqual(['1']);
  });

  it('takes entries from a closed tab, but not those of a living', async () => {
    const w = world();
    w.respondWith(async () => {
      throw offline();
    });
    const a = box(w, 'A');
    a.b.heartbeat();
    void a.b.enqueue(entry('1')).catch(() => {});
    await flush();
    w.respondWith(async (e) => e.opId);
    w.sent.length = 0;
    const bTab = box(w, 'B');
    bTab.b.heartbeat();
    await flush();
    expect(w.sent).toEqual([]); // A is still alive
    w.tick(30_000);
    bTab.b.heartbeat(); // A silent since 30 s
    await flush();
    expect(bTab.done).toEqual(['1']);
  });

  it('Entries too old are no longer sent, but reported', async () => {
    const w = world();
    w.respondWith(async () => {
      throw offline();
    });
    const { b } = box(w);
    void b.enqueue(entry('1')).catch(() => {});
    await flush();
    w.tick(MAX_AGE_MS + 1);
    w.respondWith(async (e) => e.opId);
    w.sent.length = 0;
    const later = box(w);
    await flush();
    expect(w.sent).toEqual([]);
    expect(later.failed).toEqual(['expired:1']);
  });
});

describe('Overlays', () => {
  const task = (id: string, extra: Partial<TaskDto> = {}) => ({ id, title: id, completedAt: null, listId: 'l', position: 'a' }) as TaskDto & typeof extra;
  const e = (overlay: OutboxEntry['overlay']) => ({ ...entry('x'), userId: 'u', tab: 'A', createdAt: 0, overlay }) as OutboxEntry;

  it('creates preliminary tasks, changes fields and hides deleted', () => {
    const out = applyOverlays(
      [task('a'), task('b')],
      [e({ type: 'create', tasks: [task('tmp-1')] }), e({ type: 'patch', taskId: 'a', fields: { title: 'neu' } }), e({ type: 'remove', taskId: 'b' })],
    );
    expect(out.map((x) => `${x.id}:${x.title}`)).toEqual(['a:neu', 'tmp-1:tmp-1']);
  });

  it('A confirmed task does not appear double', () => {
    expect(applyOverlays([task('a')], [e({ type: 'create', tasks: [task('a')] })])).toHaveLength(1);
  });

  it('Open column changes remain visible after reloading and do not change the server status', () => {
    const statuses = [{ id: 'a', position: 'a0', color: null }, { id: 'b', position: 'a1', color: null }] as TaskStatusDto[];
    const pending = JSON.parse(JSON.stringify([
      e({ type: 'statusPatch', statusId: 'a', fields: { position: 'a2' } }),
      e({ type: 'statusPatch', statusId: 'a', fields: { color: '#2563eb' } }),
      e({ type: 'statusPatch', statusId: 'deleted', fields: { color: '#dc2626' } }),
    ]));
    expect(applyStatusOverlays(statuses, pending).map(s => [s.id, s.color])).toEqual([['b', null], ['a', '#2563eb']]);
    expect(statuses[0]).toMatchObject({ position: 'a0', color: null });
    expect(applyStatusOverlays(statuses, [])).toBe(statuses);
  });
});
