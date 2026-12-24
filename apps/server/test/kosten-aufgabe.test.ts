import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Sums = { planCents: number; openCommittedCents: number; actualCents: number; availableCents: number };

/**
 * ADR 0116 (Review 0.111 F05): Cost of a task. Commitment/Expenditure with `taskId` Linked position and task;
 * the task shows the same sums as the budget, a position on two tasks never counts twice; who does not see the
 * budget, does not see any amounts (404, no link).
 */
dbDescribe('Costs at the task', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let standbau: string;
  let katalog: string;
  let lineId: string;
  const as = (u: User) => client(app, u.cookie);
  const costs = (u: User, tid: string) => as(u).get(`/api/tasks/${tid}/costs`);
  const memberVersion = async (u: User) => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === u.id)!.version;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    standbau = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standbau beauftragen' })).data.id;
    katalog = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Katalog drucken' })).data.id;
  });

  it('Plan 1000, Commitment 600 and Issue 200 for Task → Task shows open 400, Is 200, available 400', async () => {
    lineId = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Standbau', category: 'Messe', planCents: 100000 })).data.id;
    const c = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/commitments`, { opId: op(), id: randomUUID(), title: 'Auftrag Messebau', amountCents: 60000, date: '2027-01-15', taskId: standbau });
    expect(c.status).toBe(201);
    expect(c.data.commitments[0]).toMatchObject({ taskId: standbau, taskTitle: 'Standbau beauftragen' });
    const commitmentId = c.data.commitments[0].id;
    const e = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'Teilrechnung', amountCents: 20000, date: '2027-02-01', commitmentId, taskId: standbau });
    expect(e.status).toBe(201);
    const r = await costs(ana, standbau);
    expect(r.status).toBe(200);
    expect(r.data.lines).toHaveLength(1);
    expect(r.data.lines[0]).toMatchObject({ id: lineId, linked: true, tasks: [{ id: standbau, title: 'Standbau beauftragen' }] });
    expect(r.data.lines[0].sums as Sums).toMatchObject({ planCents: 100000, openCommittedCents: 40000, actualCents: 20000, availableCents: 40000 });
    // Link appears on both sides with meaning
    const fromTask = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`)).data.items;
    expect(fromTask).toEqual([expect.objectContaining({ kind: 'budget', id: lineId, relation: 'cost' })]);
    const fromLine = (await as(ana).get(`/api/projects/${pid}/links?kind=budget&id=${lineId}`)).data.items;
    expect(fromLine).toEqual([expect.objectContaining({ kind: 'task', id: standbau, relation: 'costOf' })]);
  });

  it('A position on two tasks never counts double', async () => {
    const r = await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: katalog }, to: { kind: 'budget', id: lineId }, on: true });
    expect(r.status).toBeLessThan(300);
    const k = (await costs(ana, katalog)).data;
    expect(k.lines).toHaveLength(1);
    expect(k.lines[0].sums.actualCents).toBe(20000);
    const all = (await as(ana).get(`/api/projects/${pid}/budget`)).data;
    expect(all.totals).toMatchObject({ planCents: 100000, actualCents: 20000 });
    expect(all.lines[0].tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Katalog drucken', 'Standbau beauftragen']);
  });

  it('without budget right: 404 at the task, no position among the links', async () => {
    expect((await costs(gast, standbau)).status).toBe(404);
    const gl = await as(gast).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`);
    expect(gl.data.items.filter((x: { kind: string }) => x.kind === 'budget')).toEqual([]);
    await as(ana).patch(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: await memberVersion(ben), patch: { profile: { access: 'view', onlyAssigned: false, ownCreated: false, material: true, intake: 'all' } } });
    expect((await costs(ben, standbau)).status).toBe(404);
    expect(JSON.stringify((await as(ben).get(`/api/projects/${pid}/links?kind=task&id=${standbau}`)).data)).not.toContain('Standbau"');
    // Foreign task as a taskId → 422
    expect((await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'x', amountCents: 1, date: '2027-02-01', taskId: randomUUID() })).status).toBe(422);
  });
});
