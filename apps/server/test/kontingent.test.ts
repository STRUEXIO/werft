import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/** ADR 0344: hour budget per project and month – status for leads, warning once per level, report PDF, across projects */
dbDescribe('Stundenkontingent', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string, ana: User, ben: User, pid: string;
  const as = (u: User) => client(app, u.cookie);
  const book = (u: User, day: string, minutes: number, extra: Record<string, unknown> = {}) => as(u).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day, minutes, ...extra });
  const quotaNotes = async () => ((await as(ana).get('/api/notifications')).data.items as { kind: string; title: string }[]).filter((n) => n.kind === 'quota');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Betreuung Müller GmbH' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('Kontingent pflegt die Leitung; bleibt beim Speichern ohne Angabe erhalten', async () => {
    expect((await as(ben).put(`/api/projects/${pid}/time-billing`, { opId: op(), customer: 'Müller', costCenter: null, billable: true, quotaHours: 10 })).status).toBe(403);
    expect((await as(ana).put(`/api/projects/${pid}/time-billing`, { opId: op(), customer: 'Müller', costCenter: null, billable: true, quotaHours: 10.1 })).status).toBe(400);
    const r = await as(ana).put(`/api/projects/${pid}/time-billing`, { opId: op(), customer: 'Müller GmbH', costCenter: null, billable: true, quotaHours: 10, quotaAlert: 80 });
    expect(r.data).toMatchObject({ quotaHours: 10, quotaAlert: 80 });
    expect(r.data.quotaNotified).toBeUndefined();
    const again = await as(ana).put(`/api/projects/${pid}/time-billing`, { opId: op(), customer: 'Müller GmbH', costCenter: '42', billable: true });
    expect(again.data.quotaHours).toBe(10);
  });

  it('Ampel und Hinweise: 80 % einmal, 100 % einmal, nächster Monat neu', async () => {
    await book(ben, '2026-11-03', 300);
    let s = (await as(ana).get(`/api/projects/${pid}/time-quota?month=2026-11`)).data;
    expect(s).toMatchObject({ quotaMinutes: 600, usedMinutes: 300, percent: 50, level: 'ok' });
    expect(await quotaNotes()).toHaveLength(0);
    await book(ben, '2026-11-04', 200, { activity: 'Support' });
    s = (await as(ana).get(`/api/projects/${pid}/time-quota?month=2026-11`)).data;
    expect(s).toMatchObject({ usedMinutes: 500, percent: 83, level: 'alert' });
    expect(s.byPerson[0]).toMatchObject({ minutes: 500 });
    expect(await quotaNotes()).toHaveLength(1);
    await book(ben, '2026-11-05', 30);
    expect(await quotaNotes()).toHaveLength(1); // still „alert“ – no second note
    await book(ben, '2026-11-06', 120);
    s = (await as(ana).get(`/api/projects/${pid}/time-quota?month=2026-11`)).data;
    expect(s.level).toBe('over');
    expect((await quotaNotes()).map((n) => n.title)).toEqual(expect.arrayContaining([expect.stringContaining('ausgeschöpft')]));
    await book(ben, '2026-11-07', 30);
    expect(await quotaNotes()).toHaveLength(2);
    // ben (member) sees neither status nor report
    expect((await as(ben).get(`/api/projects/${pid}/time-quota?month=2026-11`)).status).toBe(403);
    expect((await as(ben).get('/api/notifications')).data.items.filter((n: { kind: string }) => n.kind === 'quota')).toHaveLength(0);
    expect((await as(ana).get(`/api/projects/${pid}/time-quota?month=2026-13`)).status).toBe(400);
  });

  it('Monatsbericht als PDF und Übersicht über Projekte', async () => {
    const r = await app.request(`/api/projects/${pid}/time-quota.pdf?month=2026-11&notes=1`, { headers: { cookie: ana.cookie } });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const q = (await as(ana).get(`/api/workspaces/${ws}/time-quotas?month=2026-11`)).data;
    expect(q.items).toHaveLength(1);
    expect(q.items[0]).toMatchObject({ customer: 'Müller GmbH', quotaMinutes: 600, usedMinutes: 680, level: 'over', percent: 113 });
    expect((await as(ben).get(`/api/workspaces/${ws}/time-quotas?month=2026-11`)).data.items).toHaveLength(0);
  });
});
