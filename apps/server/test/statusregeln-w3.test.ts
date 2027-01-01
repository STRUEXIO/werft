import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { pastedTasks } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; version: number; statusId: string; completedAt: string | null };

/**
 * ADR 0170 (briefing “Contexts” W3): optional requirements for status change – a test service for all paths
 * (PATCH status, ticks, creation in the target status, import, reopening), note or lock, exception only line
 * with justification, broken rule locks, hidden predecessors only as a general obstacle, rules only line.
 */
dbDescribe('W3: Mandatory transitions', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let open: string;
  let review: string;
  let done: string;
  const as = (u: User) => client(app, u.cookie);
  const get = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as Task;
  const mk = async (title: string, extra: object = {}) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data as Task;
  const patch = async (u: User, id: string, p: object, extra: object = {}) => as(u).patch(`/api/tasks/${id}`, { opId: op(), expectedVersion: (await get(id)).version, patch: p, ...extra });
  const rule = (u: User, statusId: string, kind: string, extra: object = {}) => as(u).post(`/api/projects/${pid}/status-rules`, { opId: op(), id: randomUUID(), statusId, kind, ...extra });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Lieferung' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    open = snap.statuses.find((s: { category: string }) => s.category === 'open').id;
    done = snap.statuses.find((s: { category: string }) => s.category === 'done').id;
    review = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Prüfung', category: 'active' })).data.id;
  });

  it('Without a rule, everything remains as before', async () => {
    const t = await mk('Frei');
    expect((await patch(ana, t.id, { completed: true })).status).toBe(200);
  });

  it('Rules only manage project management; creation does not postpone existing tasks', async () => {
    const t = await mk('Schon erledigt');
    await patch(ana, t.id, { completed: true });
    expect((await rule(ben, done, 'assignee')).status).toBe(403);
    expect((await rule(ana, done, 'assignee')).status).toBe(201);
    expect((await get(t.id)).completedAt).not.toBeNull();
    expect((await as(ben).get(`/api/projects/${pid}/status-rules`)).data.items).toHaveLength(1);
  });

  it('Lock applies in all ways: hook, status selection, creation in the target status, import; starting state remains', async () => {
    const t = await mk('Programm');
    const r = await patch(ana, t.id, { completed: true });
    expect(r.status).toBe(409);
    expect(r.data).toMatchObject({ code: 'transition_blocked', current: { statusId: done, problems: [{ kind: 'assignee', mode: 'block' }] } });
    expect(r.data.message).toContain('zuständige Person');
    expect((await patch(ana, t.id, { statusId: done })).status).toBe(409);
    expect((await patch(ana, t.id, { completed: true, statusId: open })).status).toBe(409);
    expect((await patch(ana, t.id, { completed: true, statusId: review })).status).toBe(409);
    expect(await get(t.id)).toMatchObject({ statusId: open, completedAt: null });
    expect((await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Direkt fertig', statusId: done })).status).toBe(409);
    expect((await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Fertig mit Person', statusId: done, assigneeIds: [ben.id] })).status).toBe(201);
    const imp = await as(ana).post(`/api/projects/${pid}/tasks/import`, { opId: op(), source: 'paste', plan: pastedTasks('Import A\nImport B')!.plan, statusId: done });
    expect(imp.status).toBe(201);
    expect(imp.data.held).toBe(2);
    expect(imp.data.items.every((x: Task) => x.statusId === open)).toBe(true);
    // meets → goes through; the same opId gives the same result
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    const body = { opId: op(), expectedVersion: (await get(t.id)).version, patch: { completed: true } };
    expect((await as(ben).patch(`/api/tasks/${t.id}`, body)).status).toBe(200);
    expect((await as(ben).patch(`/api/tasks/${t.id}`, body)).status).toBe(200);
  });

  it('Note passes through; hidden predecessors only as a general obstacle', async () => {
    expect((await rule(ana, review, 'predecessors', { mode: 'hint' })).status).toBe(201);
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Leitung' });
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items.find((x: { id: string }) => x.id === area);
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), id: randomUUID(), name: 'Vertraulich', areaId: area })).data.id;
    const secret = await mk('Honorar verhandeln', { listId: list });
    const t = await mk('Entwurf');
    await as(ana).patch(`/api/tasks/${t.id}/dependencies`, { opId: op(), add: [secret.id], remove: [] });
    const tr = (await as(ben).get(`/api/tasks/${t.id}/transitions`)).data.statuses.find((s: { statusId: string }) => s.statusId === review);
    expect(tr.problems).toEqual([expect.objectContaining({ kind: 'predecessors', mode: 'hint', hidden: true })]);
    expect(JSON.stringify(tr)).not.toContain('Honorar');
    expect((await patch(ben, t.id, { statusId: review })).status).toBe(200);
  });

  it('Requirement as a prerequisite: only after approval has been granted', async () => {
    const approvedState = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses;
    const signed = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Abgenommen', category: 'active' })).data.id;
    expect(approvedState.length).toBeGreaterThan(0);
    await rule(ana, signed, 'approval');
    const t = await mk('Logo');
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(409);
    const ap = (await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, approverId: ben.id })).data;
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(409);
    expect((await as(ben).post(`/api/approvals/${ap.id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(200);
    expect((await patch(ana, t.id, { statusId: signed })).status).toBe(200);
  });

  it('keeps blocking rules for a plain multi-title paste into an active column', async () => {
    const target = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Scheduled', category: 'active' })).data.id;
    expect((await rule(ana, target, 'field', { ref: 'dueDate' })).status).toBe(201);
    const result = await as(ana).post(`/api/projects/${pid}/tasks/import`, {
      opId: op(), source: 'paste', plan: pastedTasks('Task one\nTask two')!.plan, statusId: target,
    });
    expect(result.status).toBe(201);
    expect(result.data.held).toBe(2);
    expect(result.data.items.map((item: Task) => item.statusId)).toEqual([open, open]);
  });

  it('Mandatory information; deleted field makes the lock need repair instead of silently passing through', async () => {
    const field = (await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), id: randomUUID(), name: 'Rechnungsnummer', kind: 'text' })).data.id;
    const shipped = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Geliefert', category: 'active' })).data.id;
    expect((await rule(ana, shipped, 'field', { ref: field, exception: true })).status).toBe(201);
    expect((await rule(ana, shipped, 'field', { ref: 'unbekannt' })).status).toBe(422);
    const t = await mk('Lieferung 1');
    const r = await patch(ana, t.id, { statusId: shipped });
    expect(r.status).toBe(409);
    expect(r.data.message).toContain('Rechnungsnummer');
    await as(ana).patch(`/api/tasks/${t.id}/fields`, { opId: op(), set: { [field]: 'R-17' } });
    expect((await patch(ana, t.id, { statusId: shipped })).status).toBe(200);
    // Exception: only management, only with justification, in the course
    const t2 = await mk('Lieferung 2');
    expect((await patch(ben, t2.id, { statusId: shipped }, { override: { reason: 'Kunde wartet' } })).status).toBe(403);
    expect((await patch(ana, t2.id, { statusId: shipped }, { override: { reason: 'Kunde wartet' } })).status).toBe(200);
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action?: string; name?: string } | null }[];
    expect(act.some((x) => x.meta?.action === 'status-override' && x.meta.name === 'Kunde wartet')).toBe(true);
    // Field deleted: Rule broken, locked, no exception
    await as(ana).del(`/api/fields/${field}`, { opId: op() });
    expect((await as(ana).get(`/api/projects/${pid}/status-rules`)).data.items.find((x: { ref: string }) => x.ref === field).broken).toBe(true);
    const t3 = await mk('Lieferung 3');
    const b = await patch(ana, t3.id, { statusId: shipped }, { override: { reason: 'trotzdem' } });
    expect(b.status).toBe(422);
    const c = await patch(ana, t3.id, { statusId: shipped });
    expect(c.status).toBe(409);
    expect(c.data.current.problems[0].kind).toBe('broken');
  });

  it('Reopening without column change does not trigger an entry rule', async () => {
    const rid = randomUUID();
    await as(ana).post(`/api/projects/${pid}/status-rules`, { opId: op(), id: rid, statusId: open, kind: 'field', ref: 'dueDate' });
    const t = await mk('Mit Frist', { dueDate: '2027-05-01', assigneeIds: [ben.id] });
    // created in the first open status (standard) – no examination during normal creation
    const plain = await mk('Ohne Frist');
    expect(plain.statusId).toBe(open);
    await patch(ana, t.id, { completed: true });
    await patch(ana, t.id, { dueDate: null });
    expect((await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: (await get(t.id)).version })).status).toBe(200);
    expect((await get(t.id)).statusId).toBe(open);
    expect((await get(t.id)).completedAt).toBeNull();
    await as(ana).del(`/api/projects/${pid}/status-rules/${rid}`, { opId: op() });
    expect((await as(ana).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: (await get(t.id)).version })).status).toBe(200);
  });
});
