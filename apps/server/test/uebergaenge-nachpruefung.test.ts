import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number; statusId: string; completedAt: string | null; transitionHint?: string };

/**
 * ADR 0173 (Review 01.11.2026, W-R04/W-R05): "Approval granted" checks the valid content status and an explicit
 * reference (task, linked file, linked page); "Remove column" checks the prerequisites of the target per task -
 * preview, stop, explicit partial processing or logged exception of the line.
 */
dbDescribe('Transitions: remove removal status and column', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let open: string;
  const as = (u: User) => client(app, u.cookie);
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as Task;
  const mk = async (title: string, extra: object = {}) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data as Task;
  const patch = async (u: User, id: string, p: object, extra: object = {}) => as(u).patch(`/api/tasks/${id}`, { opId: op(), expectedVersion: (await get(id)).version, patch: p, ...extra });
  const status = async (name: string) => (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name, category: 'active' })).data.id as string;
  const rule = (statusId: string, kind: string, extra: object = {}) => as(ana).post(`/api/projects/${pid}/status-rules`, { opId: op(), id: randomUUID(), statusId, kind, ...extra });
  const ask = (kind: string, targetId: string) => as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind, targetId, approverId: ben.id });
  const approve = async (kind: string, targetId: string) => {
    const a = (await ask(kind, targetId)).data;
    expect((await as(ben).post(`/api/approvals/${a.id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(200);
    return a.id as string;
  };
  const upload = (u: User, name: string, body: string, same?: string) =>
    Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}${same ? `&same=${same}` : ''}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kundenauftrag' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs'] } });
    open = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses.find((s: { category: string }) => s.category === 'open').id;
  });

  it('W-R04 Task: Approval applies only to the accepted content; Move/State do not change it', async () => {
    const signed = await status('Abgenommen');
    const ready = await status('Bereit');
    expect((await rule(signed, 'approval')).status).toBe(201);
    const rules = (await as(ana).get(`/api/projects/${pid}/status-rules`)).data.items;
    expect(rules.find((r: { statusId: string }) => r.statusId === signed).ref).toBe('task');
    const t = await mk('Startseite');
    await approve('task', t.id);
    // Only technical changes (status, responsible, due date, board) allow approval to be valid
    expect((await patch(ana, t.id, { statusId: ready })).status).toBe(200);
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    expect((await patch(ana, t.id, { dueDate: '2026-12-01' })).status).toBe(200);
    const g = await get(t.id);
    expect((await as(ana).post(`/api/tasks/${t.id}/board`, { opId: op(), expectedVersion: g.version, statusId: ready, afterId: null, beforeId: null })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(200);
    // back, then change content → approval obsolete
    expect((await patch(ana, t.id, { statusId: ready })).status).toBe(200);
    expect((await patch(ana, t.id, { description: 'Neuer Text nach der Abnahme' })).status).toBe(200);
    const r = await patch(ana, t.id, { statusId: signed });
    expect(r.status).toBe(409);
    expect(r.data.current.problems[0]).toMatchObject({ kind: 'approval', stale: true });
    expect(r.data.message).toContain('seit der Abnahme geändert');
    // DTO and rule are the same
    const list = (await as(ana).get(`/api/projects/${pid}/approvals?kind=task&id=${t.id}`)).data.items;
    expect(list[0].changedSince).toBe(true);
    // Renewed approval is valid
    await approve('task', t.id);
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(200);
  });

  it('W-R04 Task: Checklist and attachment count as content; tick off a point', async () => {
    const signed = await status('Abgenommen 2');
    await rule(signed, 'approval', { ref: 'task' });
    const t = await mk('Druckvorlage');
    const item = (await as(ana).post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Farben prüfen' })).data;
    await approve('task', t.id);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await as(ana).patch(`/api/checklist/${item.id}`, { opId: op(), expectedVersion: item.version, patch: { done: true } })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: open })).status).toBe(200);
    expect((await as(ana).post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Beschnitt ergänzen' })).status).toBe(201);
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(409);
  });

  it('W-R04 file: new version after approval → retake; unlinked file and task approval do not count', async () => {
    const delivered = await status('Geliefert');
    expect((await rule(delivered, 'approval', { ref: 'file' })).status).toBe(201);
    expect((await rule(delivered, 'approval', { ref: 'irgendwas' })).status).toBe(422);
    const t = await mk('Logo liefern');
    const linked = (await upload(ana, 'Logo.pdf', 'Fassung 1')).data.file.id as string;
    const other = (await upload(ana, 'Fremd.pdf', 'anderes')).data.file.id as string;
    // Invalid reference to the task itself and an unrelated file
    await approve('task', t.id);
    await approve('file', other);
    expect((await patch(ana, t.id, { statusId: delivered })).status).toBe(409);
    await as(ana).put(`/api/files/${linked}/links`, { opId: op(), taskId: t.id, on: true });
    expect((await patch(ana, t.id, { statusId: delivered })).status).toBe(409);
    await approve('file', linked);
    expect((await patch(ana, t.id, { statusId: delivered })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: open })).status).toBe(200);
    // new version of the same file → approval applies version 1, not the current
    expect((await upload(ana, 'Logo.pdf', 'Fassung 2', 'version')).status).toBe(201);
    const r = await patch(ana, t.id, { statusId: delivered });
    expect(r.status).toBe(409);
    expect(r.data.current.problems[0]).toMatchObject({ ref: 'file', stale: true });
    await approve('file', linked);
    expect((await patch(ana, t.id, { statusId: delivered })).status).toBe(200);
  });

  it('W-R04: withdrawn request and page as reference', async () => {
    const pub = await status('Veröffentlicht');
    await rule(pub, 'approval', { ref: 'page' });
    const t = await mk('Pressetext');
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Pressetext' })).data.id;
    expect((await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: t.id }, to: { kind: 'page', id: page }, on: true })).status).toBe(200);
    const a = (await ask('page', page)).data;
    expect((await as(ana).post(`/api/approvals/${a.id}/withdraw`, { opId: op() })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: pub })).status).toBe(409);
    await approve('page', page);
    expect((await patch(ana, t.id, { statusId: pub })).status).toBe(200);
  });

  it('W-R05: Remove column – preview, stop, partial processing, except for line with protocol', async () => {
    const src = await status('Entwurf');
    const dst = await status('Freigabe');
    await rule(dst, 'assignee', { exception: true });
    const ok1 = await mk('Mit Person', { statusId: src, assigneeIds: [ben.id] });
    const bad1 = await mk('Ohne Person A', { statusId: src });
    const bad2 = await mk('Ohne Person B', { statusId: src });
    const pre = (await as(ana).get(`/api/statuses/${src}/remove?target=${dst}`)).data;
    expect(pre).toMatchObject({ allowed: 1, exceptionAllowed: true });
    expect(pre.blocked.map((b: { title: string }) => b.title).sort()).toEqual(['Ohne Person A', 'Ohne Person B']);
    expect(pre.blocked[0].reason).toContain('zuständige Person');
    // Stop: Nothing Changed
    const stop = await as(ana).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst });
    expect(stop.status).toBe(409);
    expect(stop.data.code).toBe('transition_blocked');
    expect((await get(ok1.id)).statusId).toBe(src);
    // Exception only management (Ben is a member)
    expect((await as(ben).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst, override: { reason: 'Kunde wartet' } })).status).toBe(403);
    // Obsolete preview
    expect((await as(ana).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst, mode: 'allowed', expectedPlan: 'alt' })).data.code).toBe('plan_changed');
    // Partial processing: allowed migration, remain locked, column remains
    const part = await as(ana).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst, mode: 'allowed', expectedPlan: pre.planKey });
    expect(part.data).toEqual({ moved: 1, kept: 2, removed: false });
    expect((await get(ok1.id)).statusId).toBe(dst);
    expect((await get(bad1.id)).statusId).toBe(src);
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.statuses.some((s: { id: string }) => s.id === src)).toBe(true);
    // Exception of the line: all move, column away, justification in the course of each task
    const all = await as(ana).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst, override: { reason: 'Kunde wartet' } });
    expect(all.data).toEqual({ moved: 2, kept: 0, removed: true });
    expect((await get(bad2.id)).statusId).toBe(dst);
    const act = (await as(ana).get(`/api/projects/${pid}/activity?task=${bad1.id}`)).data.items as { meta: { action: string; name?: string } }[];
    expect(act.some((x) => x.meta.action === 'status-override' && x.meta.name === 'Kunde wartet')).toBe(true);
  });

  it('W-R05: Exception not allowed → only partial processing; without rule as before', async () => {
    const src = await status('Sammeln');
    const dst = await status('Geprüft');
    await rule(dst, 'field', { ref: 'dueDate' });
    await mk('Ohne Frist', { statusId: src });
    const pre = (await as(ana).get(`/api/statuses/${src}/remove?target=${dst}`)).data;
    expect(pre.exceptionAllowed).toBe(false);
    expect((await as(ana).post(`/api/statuses/${src}/remove`, { opId: op(), targetStatusId: dst, override: { reason: 'Bitte trotzdem' } })).status).toBe(422);
    const free = await status('Frei');
    const loose = await status('Lose');
    await mk('Irgendwas', { statusId: loose });
    expect((await as(ana).post(`/api/statuses/${loose}/remove`, { opId: op(), targetStatusId: free })).data).toEqual({ moved: 1, kept: 0, removed: true });
  });

  it('W-R06: Notice rule does not lock, the answer has the text – status selection, tick, board; no text without a note', async () => {
    const review = await status('Review');
    await rule(review, 'field', { ref: 'description', mode: 'hint' });
    const t = await mk('Ohne Beschreibung');
    const r = await patch(ana, t.id, { statusId: review });
    expect(r.status).toBe(200);
    expect(r.data.transitionHint).toBe('„Review“ empfiehlt: die Angabe „Beschreibung“.');
    const g = await get(t.id);
    expect(g.transitionHint).toBeUndefined();
    const t2 = await mk('Zweite');
    const b = await as(ana).post(`/api/tasks/${t2.id}/board`, { opId: op(), expectedVersion: t2.version, statusId: review, afterId: null, beforeId: null });
    expect(b.data.transitionHint).toContain('Beschreibung');
    const t3 = await mk('Mit Beschreibung');
    expect((await patch(ana, t3.id, { description: 'steht da' })).status).toBe(200);
    const plain = await patch(ana, t3.id, { statusId: review });
    expect(plain.status).toBe(200);
    expect(plain.data.transitionHint).toBeUndefined();
    // Catch: Filled column with note
    const done = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses.find((s: { category: string }) => s.category === 'done').id;

    const rr = await rule(done, 'assignee', { mode: 'hint' });
    const c = await patch(ana, t3.id, { completed: true });
    expect([rr.status, rr.data, c.status, c.data.statusId === review]).toEqual([201, expect.anything(), 200, true]);
    expect(c.data.transitionHint).toContain('zuständige Person');
  });
});
