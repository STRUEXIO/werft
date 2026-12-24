import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Time & Evidence (W6/G07, ADR 0085) – Approval Z1: a corrected time booking updates the evaluation without
 * silently rewriting the previously released record. Timer separate from bookings (double start, change,
 * forgotten timer).
 */
dbDescribe('Time & Evidence', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let taskId: string;
  const as = (u: User) => client(app, u.cookie);
  const entry = (u: User, minutes: number, extra: object = {}) => as(u).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes, ...extra });
  const view = async (u: User, q = '?from=2026-10-01&to=2026-10-31') => (await as(u).get(`/api/projects/${pid}/time${q}`)).data;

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
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Workshop vorbereiten' })).data.id;
  });

  it('Z1: Correction updates the evaluation, the released version remains; new version replaced with reference', async () => {
    const e1 = await entry(ben, 120, { taskId, activity: 'Vorbereitung', state: 'submitted' });
    expect(e1.status).toBe(201);
    await entry(ben, 30, { activity: 'Abstimmung' }); // Design – not in proof
    await entry(ana, 60, { taskId, activity: 'Vorbereitung', state: 'submitted' });
    expect((await as(ben).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-10-01', to: '2026-10-31' })).status).toBe(403);
    const r1 = await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-10-01', to: '2026-10-31' });
    expect(r1.status).toBe(201);
    expect(r1.data).toMatchObject({ number: 1, totalMinutes: 180, changedSince: false });
    expect(r1.data.entries).toHaveLength(2);
    // Correction without reason: rejected; with reason: held
    expect((await as(ben).patch(`/api/projects/${pid}/time/${e1.data.id}`, { opId: op(), expectedVersion: e1.data.version, patch: { minutes: 90 } })).status).toBe(422);
    const c = await as(ben).patch(`/api/projects/${pid}/time/${e1.data.id}`, { opId: op(), expectedVersion: e1.data.version, patch: { minutes: 90 }, reason: 'Pause vergessen abzuziehen' });
    expect(c.data).toMatchObject({ minutes: 90, corrections: 1 });
    const v = await view(ana);
    expect(v.byPerson.find((x: { label: string }) => x.label === 'ben')).toMatchObject({ submittedMinutes: 90, draftMinutes: 30 });
    const rep = v.reports.find((x: { id: string }) => x.id === r1.data.id);
    expect(rep).toMatchObject({ totalMinutes: 180, changedSince: true });
    expect(rep.entries.find((x: { userName: string }) => x.userName === 'ben').minutes).toBe(120);
    // Version in the database invariable
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    await expect(db.update(schema.timeReport).set({ note: 'still' }).where(eq(schema.timeReport.id, r1.data.id))).rejects.toThrow();
    const r2 = await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-10-01', to: '2026-10-31' });
    expect(r2.data).toMatchObject({ number: 2, totalMinutes: 150 });
    const after = await view(ana);
    expect(after.reports.find((x: { id: string }) => x.id === r1.data.id).supersededBy).toBe(r2.data.id);
  });

  it('personal: member only sees own times and evidence; guest never; nothing in the course', async () => {
    const b = await view(ben);
    expect(b.lead).toBe(false);
    expect(new Set(b.entries.map((x: { userName: string }) => x.userName))).toEqual(new Set(['ben']));
    expect(b.reports).toEqual([]);
    const a = await view(ana);
    expect(new Set(a.entries.map((x: { userName: string }) => x.userName))).toEqual(new Set(['ana', 'ben']));
    expect((await as(gast).get(`/api/projects/${pid}/time`)).status).toBe(403);
    expect((await entry(gast, 10)).status).toBe(403);
    const other = (await view(ana)).entries.find((x: { userName: string }) => x.userName === 'ana');
    expect((await as(ben).patch(`/api/projects/${pid}/time/${other.id}`, { opId: op(), expectedVersion: other.version, patch: { minutes: 1 }, reason: 'x' })).status).toBe(404);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).not.toContain('time.');
    expect((await entry(ben, 10, { day: '2099-01-01' })).status).toBe(422);
  });

  it('Timer: double start = same timer; change only explicitly (draft arises); forgotten timer takes duration', async () => {
    const s1 = await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), taskId });
    expect(s1.status).toBe(200);
    const s2 = await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), taskId });
    expect(s2.data.timer.startedAt).toBe(s1.data.timer.startedAt);
    const other = await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), activity: 'Abstimmung' });
    expect(other.status).toBe(422);
    expect(other.data.message).toMatch(/läuft schon ein Timer/);
    const sw = await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), activity: 'Abstimmung', switch: true });
    expect(sw.data.stopped).toMatchObject({ state: 'draft', taskTitle: 'Workshop vorbereiten', minutes: 1 });
    // Forget: Start 14 hours back
    const { db, schema } = await import('../src/platform/db/index.js');
    await db.update(schema.timeTimer).set({ startedAt: new Date(Date.now() - 14 * 3600000) });
    const stop = await as(ben).post(`/api/projects/${pid}/timer/stop`, { opId: op() });
    expect(stop.status).toBe(422);
    expect(stop.data.message).toMatch(/lief 14 Stunden/);
    const ok = await as(ben).post(`/api/projects/${pid}/timer/stop`, { opId: op(), minutes: 45 });
    expect(ok.data.entry).toMatchObject({ minutes: 45, activity: 'Abstimmung', state: 'draft' });
    expect((await view(ben, '')).timer).toBeNull();
    // Draft submissions
    const sub = await as(ben).post(`/api/projects/${pid}/time-submit`, { opId: op(), from: '2026-01-01', to: '2099-12-31' });
    expect(sub.data.count).toBeGreaterThanOrEqual(2);
  });
});
