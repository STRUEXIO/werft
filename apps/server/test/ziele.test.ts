import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Objectives & Risks (W6/G11 Register, ADR 0084) – Approval Z1: Measure completed, goal not yet achieved; risk
 * remains in observation despite completed countermeasure. History (measurements, exams); guests see nothing.
 */
dbDescribe('Objectives and Risks', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let measureId: string;
  const as = (u: User) => client(app, u.cookie);
  const reg = async (u: User = ana) => (await as(u).get(`/api/projects/${pid}/goals`)).data;
  const done = async (taskId: string) => {
    const t = (await as(ana).get(`/api/tasks/${taskId}`)).data;
    return as(ana).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: t.version ?? t.task?.version, patch: { completed: true } });
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Förderprojekt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Pia Partner', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('Z1 Objective: Measure completed, goal remains open; measured values as history; status only expressly, with reason', async () => {
    const g = await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: '30 Schulen erreicht', criterion: 'Anzahl teilnehmender Schulen', unit: 'Schulen', baseline: 5, target: 30, dueDate: '2027-07-31', ownerId: ben.id });
    expect(g.status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: 'x', ownerId: gast.id })).status).toBe(422);
    const m = await as(ben).post(`/api/projects/${pid}/goals/${g.data.id}/measures`, { opId: op(), title: 'Schulen anschreiben' });
    expect(m.status).toBe(201);
    measureId = m.data.id;
    await done(m.data.id);
    let goal = (await reg()).goals[0];
    expect(goal).toMatchObject({ state: 'open', measures: { done: 1, total: 1 } });
    await as(ben).post(`/api/projects/${pid}/goals/${goal.id}/measurements`, { opId: op(), id: randomUUID(), value: 12, date: '2027-03-01' });
    await as(ben).post(`/api/projects/${pid}/goals/${goal.id}/measurements`, { opId: op(), id: randomUUID(), value: 18, date: '2027-05-01', note: 'nach Messe' });
    goal = (await reg()).goals[0];
    expect(goal.current).toMatchObject({ value: 18, date: '2027-05-01' });
    expect(goal.measurements.map((x: { value: number }) => x.value)).toEqual([18, 12]);
    expect(goal.state).toBe('open');
    const set = await as(ana).patch(`/api/projects/${pid}/goals/${goal.id}`, { opId: op(), expectedVersion: goal.version, patch: { state: 'missed' }, reason: 'Förderende vorgezogen' });
    expect(set.data).toMatchObject({ state: 'missed', stateReason: 'Förderende vorgezogen' });
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('offen → verfehlt – Förderende vorgezogen');
    // the measure knows its objective
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${m.data.id}`)).data.items as { kind: string; title: string }[];
    expect(links).toContainEqual(expect.objectContaining({ kind: 'goal', title: '30 Schulen erreicht' }));
  });

  it('Z1 Risk: Countermeasure completed, risk remains under observation; examination always in history; examination date due', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: 'Referentin fällt aus', cause: 'nur eine Person geplant', event: 'Workshop ohne Leitung', impact: 'Termin muss verschoben werden', probability: 2, severity: 3, ownerId: ana.id, nextReview: '2026-01-10' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ state: 'open', reviewDue: true, reviews: [{ probability: 2, severity: 3, state: 'open' }] });
    const m = await as(ana).post(`/api/projects/${pid}/risks/${r.data.id}/measures`, { opId: op(), title: 'Vertretung anfragen' });
    await done(m.data.id);
    const rv = await as(ana).post(`/api/projects/${pid}/risks/${r.data.id}/review`, { opId: op(), expectedVersion: r.data.version, probability: 1, severity: 3, state: 'watching', nextReview: '2099-01-01', note: 'Vertretung zugesagt' });
    expect(rv.data).toMatchObject({ state: 'watching', probability: 1, reviewDue: false, measures: { done: 1, total: 1 } });
    expect(rv.data.reviews).toHaveLength(2);
    expect(rv.data.reviews[0]).toMatchObject({ note: 'Vertretung zugesagt', state: 'watching' });
    // Invalid level
    expect((await as(ana).post(`/api/projects/${pid}/risks/${r.data.id}/review`, { opId: op(), expectedVersion: rv.data.version, probability: 4, severity: 3, state: 'open' })).status).toBe(400);
  });

  it('Guests never (register, history, links); member reads and maintains', async () => {
    expect((await as(gast).get(`/api/projects/${pid}/goals`)).status).toBe(403);
    expect((await as(gast).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: 'x', probability: 1, severity: 1 })).status).toBe(403);
    const act = JSON.stringify((await as(gast).get(`/api/projects/${pid}/activity`)).data);
    expect(act).not.toContain('goal-');
    expect(act).not.toContain('risk-');
    const t = (await reg(ben)).goals[0];
    expect(t.title).toBe('30 Schulen erreicht');
    expect((await reg(ben)).canEdit).toBe(true);
    const links = await as(gast).get(`/api/projects/${pid}/links?kind=task&id=${measureId}`);
    expect(links.status).toBe(200);
    expect((links.data.items as { kind: string }[]).some((x) => x.kind === 'goal')).toBe(false);
    expect((await as(gast).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: measureId }, to: { kind: 'goal', id: t.id }, on: false })).status).toBeGreaterThanOrEqual(403);
  });
});
