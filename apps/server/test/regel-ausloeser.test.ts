import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { addDays, pastedTasks, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0377: additional triggers of own rules (A14) – task created (with origin), leave column, add/remove
 * label, change/reach due date, checklist complete, predecessor completed, field changed.
 */
dbDescribe('Further triggers of own rules (ADR 0377)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* all */
    }
  };
  const project = async (name: string) => {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data.id as string;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const mark = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Markiert', color: 'teal' })).data.id as string;
    return { pid, mark };
  };
  const rule = async (pid: string, when: object, then: object[]) => {
    const r = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Test', params: { when, then }, state: 'active' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data as { id: string; version: number; params: { when: Record<string, unknown> } };
  };
  const task = async (pid: string, title: string, extra: object = {}) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data as { id: string; version: number };
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as { id: string; version: number; dueDate: string | null; assigneeIds: string[]; labelIds: string[]; statusId: string };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('only considers matching active rules on unarchived projects', async () => {
    const { db } = await import('../src/platform/db/index.js');
    const { hasActiveSignalRule } = await import('../src/modules/automations/signal.js');
    const { pid } = await project('Archived rules');
    const active = () => db.transaction(tx => hasActiveSignalRule(tx, pid, 'task.created'));
    expect(await active()).toBe(false);
    await rule(pid, { kind: 'created', from: ['manual'] }, [{ kind: 'due', inWorkdays: 0, onlyIfEmpty: true }]);
    expect(await active()).toBe(true);
    const path = `/api/projects/${pid}`;
    const current = (await as(ana).get(path)).data;
    const result = await as(ana).patch(path, { opId: op(), expectedVersion: current.version, patch: { archived: true } });
    expect(result.data.archived).toBe(true);
    expect(await active()).toBe(false);
  });

  it('runs an active creation rule for each pasted title exactly once on replay', async () => {
    const { pid } = await project('Pasted titles');
    await rule(pid, { kind: 'created', from: ['manual'] }, [{ kind: 'due', inWorkdays: 0, onlyIfEmpty: true }]);
    const body = { opId: op(), source: 'paste', plan: pastedTasks('First item\nSecond item')!.plan };
    const path = `/api/projects/${pid}/tasks/import`;
    const result = await as(ana).post(path, body);
    expect(result.status).toBe(201);
    expect((await as(ana).post(path, body)).data).toEqual(result.data);
    await drain();
    expect(result.data.items).toHaveLength(2);
    for (const item of result.data.items) {
      const current = await get(item.id);
      expect(current.dueDate).not.toBeNull();
      expect(current.version).toBe(item.version + 1);
    }
  });

  it('Task created: origin by hand yes, via API only when hooked; standard without template and repetition', async () => {
    const { pid } = await project('Angelegt');
    const r = await rule(pid, { kind: 'created' }, [{ kind: 'due', inWorkdays: 0, onlyIfEmpty: true }]);
    expect(r.params.when.from).toEqual(['manual', 'content', 'ai', 'intake', 'api']);
    const a = await task(pid, 'Von Hand');
    const b = await task(pid, 'Mit eigener Frist', { dueDate: '2030-01-15' });
    await drain();
    expect((await get(a.id)).dueDate).not.toBeNull();
    expect((await get(b.id)).dueDate).toBe('2030-01-15');
    // only “by hand” hooked: created via an API access, the rule does not work
    await as(ana).post(`/api/automations/${r.id}/pause`, { opId: op() }).catch(() => undefined);
    const { pid: p2 } = await project('Nur von Hand');
    await rule(p2, { kind: 'created', from: ['manual'] }, [{ kind: 'due', inWorkdays: 0, onlyIfEmpty: true }]);
    const secret = (await as(ana).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Skript', scope: 'write', expiresInDays: 30 })).data.secret as string;
    const viaApi = await app.request(`/api/projects/${p2}/tasks`, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ opId: op(), title: 'Per API' }) });
    const apiTask = (await viaApi.json()) as { id: string };
    const hand = await task(p2, 'Per Hand');
    await drain();
    expect((await get(apiTask.id)).dueDate).toBeNull();
    expect((await get(hand.id)).dueDate).not.toBeNull();
    // Empty origin is rejected
    expect((await as(ana).post(`/api/projects/${p2}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Leer', params: { when: { kind: 'created', from: [] }, then: [{ kind: 'due', inWorkdays: 0 }] }, state: 'active' })).status).toBe(422);
  });

  it('Leave column and add/remove label', async () => {
    const { pid, mark } = await project('Spalten');
    const review = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Korrektur', category: 'active' })).data.id as string;
    const urgent = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Eilig', color: 'red' })).data.id as string;
    await rule(pid, { kind: 'statusLeft', statusId: review }, [{ kind: 'label', labelId: mark }]);
    await rule(pid, { kind: 'labeled', labelId: urgent }, [{ kind: 'assign', to: { kind: 'person', userId: ben.id } }]);
    await rule(pid, { kind: 'unlabeled', labelId: urgent }, [{ kind: 'notify', to: { kind: 'person', userId: ben.id }, text: 'Nicht mehr eilig: {title}' }]);
    const t = await task(pid, 'Artikel', { statusId: review });
    const open = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses.find((s: { category: string }) => s.category === 'open').id;
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: (await get(t.id)).version, patch: { statusId: open } });
    await drain();
    expect((await get(t.id)).labelIds).toContain(mark);
    await as(ana).patch(`/api/tasks/${t.id}/labels`, { opId: op(), add: [urgent], remove: [] });
    await drain();
    expect((await get(t.id)).assigneeIds).toEqual([ben.id]);
    await as(ana).patch(`/api/tasks/${t.id}/labels`, { opId: op(), add: [], remove: [urgent] });
    await drain();
    const inbox = (await as(ben).get('/api/notifications')).data.items as { title: string }[];
    expect(inbox.some((n) => n.title === 'Nicht mehr eilig: Artikel')).toBe(true);
  });

  it('Due date set (not postponed), checklist complete, predecessor completed, field changed', async () => {
    const { pid, mark } = await project('Details');
    await rule(pid, { kind: 'dueChanged', change: 'set' }, [{ kind: 'assign', to: { kind: 'person', userId: ben.id } }]);
    const d = await task(pid, 'Frist');
    await as(ana).patch(`/api/tasks/${d.id}`, { opId: op(), expectedVersion: d.version, patch: { dueDate: '2030-02-01' } });
    await drain();
    expect((await get(d.id)).assigneeIds).toEqual([ben.id]);
    const e = await task(pid, 'Schon mit Frist', { dueDate: '2030-02-01' });
    await as(ana).patch(`/api/tasks/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { dueDate: '2030-02-03' } });
    await drain();
    expect((await get(e.id)).assigneeIds).toEqual([]);

    const { pid: p2, mark: m2 } = await project('Checkliste');
    await rule(p2, { kind: 'checklistDone' }, [{ kind: 'label', labelId: m2 }]);
    const c = await task(p2, 'Packliste');
    const i1 = (await as(ana).post(`/api/tasks/${c.id}/checklist`, { opId: op(), text: 'Zelt' })).data;
    const i2 = (await as(ana).post(`/api/tasks/${c.id}/checklist`, { opId: op(), text: 'Kabel' })).data;
    await as(ana).patch(`/api/checklist/${i1.id}`, { opId: op(), expectedVersion: i1.version, patch: { done: true } });
    await drain();
    expect((await get(c.id)).labelIds).not.toContain(m2);
    await as(ana).patch(`/api/checklist/${i2.id}`, { opId: op(), expectedVersion: i2.version, patch: { done: true } });
    await drain();
    expect((await get(c.id)).labelIds).toContain(m2);

    const { pid: p3, mark: m3 } = await project('Vorgänger');
    await rule(p3, { kind: 'unblocked' }, [{ kind: 'label', labelId: m3 }]);
    const before = await task(p3, 'Bühne bauen');
    const after = await task(p3, 'Probe');
    await as(ana).patch(`/api/tasks/${after.id}/dependencies`, { opId: op(), add: [before.id], remove: [] });
    await as(ana).patch(`/api/tasks/${before.id}`, { opId: op(), expectedVersion: (await get(before.id)).version, patch: { completed: true } });
    await drain();
    expect((await get(after.id)).labelIds).toContain(m3);

    const field = (await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Ort', kind: 'text' })).data.id as string;
    await rule(pid, { kind: 'fieldChanged', fieldId: field }, [{ kind: 'label', labelId: mark }]);
    const f = await task(pid, 'Feld');
    await as(ana).patch(`/api/tasks/${f.id}/fields`, { opId: op(), set: { [field]: 'Halle 3' } });
    await drain();
    expect((await get(f.id)).labelIds).toContain(mark);
  });

  it('Due date achieved: daily reconciliation, once per task, not for completed', async () => {
    const { pid, mark } = await project('Fristen');
    const today = todayIn('Europe/Berlin');
    const r = await rule(pid, { kind: 'dueReached', offsetDays: -1 }, [{ kind: 'label', labelId: mark }]);
    const soon = await task(pid, 'Morgen fällig', { dueDate: addDays(today, 1) });
    const later = await task(pid, 'Später', { dueDate: addDays(today, 5) });
    const done = await task(pid, 'Schon erledigt', { dueDate: addDays(today, 1) });
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });
    const pv = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A14', params: r.params })).data;
    expect(pv.wouldRun).toBe(true);
    const { sweepTimeRules } = await import('../src/modules/automations/engine.js');
    await sweepTimeRules(today);
    await sweepTimeRules(today);
    expect((await get(soon.id)).labelIds).toContain(mark);
    expect((await get(later.id)).labelIds).not.toContain(mark);
    expect((await get(done.id)).labelIds).not.toContain(mark);
    const runs = (await as(ana).get(`/api/automations/${r.id}/runs`)).data.items as { state: string }[];
    expect(runs.filter((x) => x.state === 'done')).toHaveLength(1);
  });

  it('previews, moves and catches up timed deadlines only once, with completed and date-only controls', async () => {
    const { pid, mark } = await project('Timed deadlines');
    const dueDate = addDays(todayIn('Europe/Berlin'), 2);
    const r = await rule(pid, { kind: 'dueReached', offsetMinutes: -60 }, [{ kind: 'label', labelId: mark }]);
    const a = await task(pid, 'Scheduled', { dueDate, dueTime: '12:00' });
    const done = await task(pid, 'Completed', { dueDate, dueTime: '12:00' });
    const dateOnly = await task(pid, 'Date only', { dueDate });
    const moved = await task(pid, 'Moved', { dueDate, dueTime: '12:00' });
    const pv = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A14', params: r.params })).data;
    expect(pv.wouldRun).toBe(true);
    const at = Date.parse(pv.schedule.at);
    const { utcToZoned } = await import('@werft/domain');
    expect(utcToZoned(new Date(at), pv.schedule.zone)).toEqual({ day: dueDate, time: '11:00' });
    for (const [t, patch] of [[done, { completed: true }], [moved, { dueTime: '13:00' }]] as const) {
      expect((await as(ana).patch('/api/tasks/' + t.id, { opId: op(), expectedVersion: t.version, patch })).status).toBe(200);
    }
    const { sweepTimedRules, sweepTimeRules } = await import('../src/modules/automations/engine.js');
    await sweepTimeRules(dueDate);
    await sweepTimedRules(new Date(at - 1));
    expect((await get(a.id)).labelIds).not.toContain(mark);
    await Promise.all([sweepTimedRules(new Date(at)), sweepTimedRules(new Date(at))]);
    expect((await get(a.id)).labelIds).toContain(mark);
    expect((await get(moved.id)).labelIds).not.toContain(mark);
    await sweepTimedRules(new Date(at + 7200000));
    expect((await get(moved.id)).labelIds).toContain(mark);
    for (const t of [done, dateOnly]) expect((await get(t.id)).labelIds).not.toContain(mark);
    const runs = (await as(ana).get('/api/automations/' + r.id + '/runs')).data.items;
    expect(runs).toHaveLength(3);
    expect(runs).toContainEqual(expect.objectContaining({ state: 'done', schedule: { ...pv.schedule, finishedAt: expect.any(String) } }));
    expect(runs).toContainEqual(expect.objectContaining({ state: 'skipped', reason: expect.stringMatching(/erledigt|completed/i) }));
  });

  it('resolves Berlin gaps and overlaps before applying elapsed minutes', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const { scheduledMs } = await import('../src/modules/automations/timed.js');
    const { pid } = await project('DST');
    for (const [dueDate, dueTime, minutes] of [['2030-03-31', '02:30', 0], ['2030-10-27', '02:30', 0], ['2030-03-31', '01:30', 60]] as const) {
      const t = await task(pid, 'Transition', { dueDate, dueTime });
      const [row] = await db.select({ at: scheduledMs(minutes, 'Europe/Berlin') }).from(schema.task).where(eq(schema.task.id, t.id));
      expect(row?.at).toBe(Date.parse(dueDate + 'T01:30:00Z'));
    }
  });

  it('respects pausing and lost project leadership before a timed run', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, and } = await import('drizzle-orm');
    const { sweepTimedRules } = await import('../src/modules/automations/engine.js');
    for (const pause of [true, false]) {
      const { pid, mark } = await project(pause ? 'Pause' : 'Revoke');
      const r = await rule(pid, { kind: 'dueReached', offsetMinutes: 5 }, [{ kind: 'label', labelId: mark }]);
      const t = await task(pid, 'Control', { dueDate: addDays(todayIn('Europe/Berlin'), 1), dueTime: '12:00' });
      if (pause) {
        expect((await as(ana).patch('/api/automations/' + r.id, { opId: op(), expectedVersion: r.version, patch: { state: 'paused' } })).status).toBe(200);
      } else {
        const m = schema.projectMember;
        await db.update(m).set({ role: 'member' }).where(and(eq(m.projectId, pid), eq(m.userId, ana.id)));
      }
      await sweepTimedRules(new Date(Date.now() + 2 * 86400000));
      expect((await get(t.id)).labelIds).not.toContain(mark);
      const [row] = await db.select().from(schema.automationRule).where(eq(schema.automationRule.id, r.id));
      expect(row?.state).toBe(pause ? 'paused' : 'error');
    }
  });
});
