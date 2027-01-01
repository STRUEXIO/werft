import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Run = { state: string; reason: string; effects: string[] };

/**
 * ADR 0127 (check 0.111 U01 “Extend recipes to configurable rules”): own rule A14 – trigger column or
 * assignment, conditions over stable IDs, actions responsible/due/label/note/next step; preview, protocol,
 * one-time effect, loop protection; never status or done.
 */
dbDescribe('Own rules (A14)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let review: string;
  let urgent: string;
  let listId: string;
  const as = (u: User) => client(app, u.cookie);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* all */
    }
  };
  const rule = async (name: string, params: object) => {
    const r = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name, params, state: 'active' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data as { id: string; version: number; params: Record<string, unknown> };
  };
  const runsOf = async (id: string) => (await as(ana).get(`/api/automations/${id}/runs`)).data.items as Run[];
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as { id: string; version: number; dueDate: string | null; assigneeIds: string[]; labelIds: string[]; statusId: string; completedAt: string | null };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Redaktion' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    review = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Korrektur', category: 'active' })).data.id;
    urgent = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Eilig', color: 'red' })).data.id;
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
  });

  it('Enter column → Ben responsible, due date, note; preview = result; once', async () => {
    const r = await rule('Korrektur übernehmen', {
      when: { kind: 'status', statusId: review },
      then: [
        { kind: 'assign', to: { kind: 'person', userId: ben.id } },
        { kind: 'due', inWorkdays: 2 },
        { kind: 'notify', to: { kind: 'assignees' }, text: 'Bitte korrigieren: {title}' },
      ],
    });
    expect(r.params).toMatchObject({ if: { openOnly: true, listId: null } });
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Leitartikel' })).data;
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { statusId: review } });
    // Preview on the real example, without effect
    const pv = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A14', params: r.params })).data;
    expect(pv.wouldRun).toBe(true);
    expect(pv.effects).toHaveLength(3);
    expect((await get(t.id)).assigneeIds).toEqual([]);
    await drain();
    const after = await get(t.id);
    expect(after.assigneeIds).toEqual([ben.id]);
    expect(after.dueDate).not.toBeNull();
    expect(after.statusId).toBe(review);
    expect(after.completedAt).toBeNull();
    const inbox = (await as(ben).get('/api/notifications')).data.items as { title: string }[];
    expect(inbox.some((n) => n.title === 'Bitte korrigieren: Leitartikel')).toBe(true);
    const runs = await runsOf(r.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: 'done' });
    expect(runs[0]!.effects[0]).toMatch(/zuständig/);
    // Re-entry: due date “only if empty” and Ben already responsible → only the note
    const cur = await get(t.id);
    const back = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: cur.version, patch: { statusId: (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses[0].id } });
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: back.data.version, patch: { statusId: review } });
    await drain();
    const second = await runsOf(r.id);
    expect(second).toHaveLength(2);
    expect(second[0]).toMatchObject({ state: 'done', effects: [expect.stringMatching(/^Hinweis/)] });
    await as(ana).patch(`/api/automations/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { state: 'paused' } });
  });

  it('Assignment → Label and next step; Condition List/Label about IDs; Loop protection', async () => {
    const r = await rule('Ben bekommt Eiliges', {
      when: { kind: 'assigned', userId: ben.id },
      if: { listId, labelId: null, openOnly: true },
      then: [
        { kind: 'label', labelId: urgent },
        { kind: 'nextStep', title: 'Rückmeldung zu {title}', assignTo: { kind: 'person', userId: ben.id }, dueInWorkdays: 1 },
      ],
    });
    const self = await rule('Ben-Kette', { when: { kind: 'assigned', userId: ben.id }, then: [{ kind: 'assign', to: { kind: 'person', userId: ben.id } }] });
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Bildstrecke' })).data;
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    await drain();
    expect((await get(t.id)).labelIds).toEqual([urgent]);
    const all = (await as(ana).get(`/api/projects/${pid}/tasks?state=all`)).data.items as { title: string; assigneeIds: string[] }[];
    const next = all.filter((x) => x.title === 'Rückmeldung zu Bildstrecke');
    expect(next).toHaveLength(1);
    expect(next[0]!.assigneeIds).toEqual([ben.id]);
    // The second rule has nothing to do (Ben is already in charge) – no endless loop over new assignments
    expect((await runsOf(self.id)).every((x) => x.state !== 'failed')).toBe(true);
    // Assignment to Ana does not trigger the Ben rule
    const t2 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Glosse' })).data;
    await as(ana).patch(`/api/tasks/${t2.id}/assignees`, { opId: op(), add: [ana.id], remove: [] });
    await drain();
    expect((await get(t2.id)).labelIds).toEqual([]);
  });

  it('Invalid: no action, more than three or invalid status ID', async () => {
    const bad = (params: object) => as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'x', params, state: 'paused' });
    expect((await bad({ when: { kind: 'status', statusId: review }, then: [] })).status).toBe(422);
    expect((await bad({ when: { kind: 'status', statusId: review }, then: [{ kind: 'status', statusId: 'ungueltig' }] })).status).toBe(422);
    const four = Array.from({ length: 4 }, () => ({ kind: 'due', inWorkdays: 1 }));
    expect((await bad({ when: { kind: 'status', statusId: review }, then: four })).status).toBe(422);
  });
  it('records a partial run and repairs only the missing assignment after a departure', async () => {
    const statusId = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Exit test', category: 'active' })).data.id;
    const r = await rule('After departure', { when: { kind: 'status', statusId }, then: [
      { kind: 'assign', to: { kind: 'person', userId: ben.id } }, { kind: 'due', inWorkdays: 2 },
    ] });
    const lone = await rule('Only assignment', { when: { kind: 'status', statusId }, then: [
      { kind: 'assign', to: { kind: 'person', userId: ben.id } },
    ] });
    const remove = await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op() });
    expect(remove.status).toBeLessThan(300);
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Transfer' })).data;
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { statusId } });
    await drain();
    const [run] = await runsOf(r.id) as (Run & { id: string })[];
    expect(run).toMatchObject({ state: 'failed', assignment: { intended: ben.id, repaired: false } });
    expect(run!.effects).toHaveLength(1);
    expect((await runsOf(lone.id))[0]).toMatchObject({ state: 'failed', effects: [] });
    const path = '/api/automation-runs/' + run!.id;
    const before = await get(t.id);
    expect(before.assigneeIds).toEqual([]);
    expect(before.dueDate).toBeTruthy();
    expect((await as(ana).post(path + '/retry', {})).status).toBe(422);
    const body = { opId: op(), userId: ana.id, expectedVersion: before.version };
    expect((await as(ben).post(path + '/reassign', body)).status).toBe(404);
    expect((await as(ana).post(path + '/reassign', { ...body, opId: op(), expectedVersion: 1 })).status).toBe(409);
    expect((await as(ana).post(path + '/reassign', body)).status).toBe(200);
    expect((await as(ana).post(path + '/reassign', body)).status).toBe(200);
    expect(await get(t.id)).toMatchObject({ assigneeIds: [ana.id], dueDate: before.dueDate, version: before.version + 1 });
    expect((await runsOf(r.id))[0]).toMatchObject({ assignment: { repaired: true, replacement: ana.id } });
  });
});
