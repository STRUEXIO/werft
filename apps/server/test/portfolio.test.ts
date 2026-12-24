import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Paket P24 „Portfolio“: Phase und Zeitraum je Projekt, Lobby-Karten mit Verzug, nächstem Meilenstein und Leitung,
 * Zeitachse über alle eigenen Projekte – immer nur Sichtbares (Zugriffsbereich, Gast auf einzelnen Aufgaben).
 */
dbDescribe('Portfolio: Phase, Zeitraum, Zeitachse', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let tara: User;
  let pid: string;
  let other: string;
  const today = todayIn('Europe/Berlin');
  const ids: Record<string, string> = {};
  const as = (u: User) => client(app, u.cookie);
  const card = async (u: User, id: string) => ((await as(u).get(`/api/workspaces/${ws}/projects`)).data.items as { id: string }[]).find((p) => p.id === id) as Record<string, any>;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bens Projekt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const add = async (title: string, body: Record<string, unknown>) => {
      const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
      const r = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: body });
      ids[title] = t.id;
      return r.data;
    };
    await add('Anmeldung schließen', { dueDate: addDays(today, 20), milestone: true });
    await add('Programm steht', { dueDate: addDays(today, 5), milestone: true });
    await add('Busse buchen', { dueDate: addDays(today, -2) });
    await add('Zelte zählen', { startDate: addDays(today, -10), dueDate: addDays(today, 40) });
    const done = await add('Kickoff', { dueDate: addDays(today, -30), milestone: true });
    const statuses = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses as { id: string; category: string }[];
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { statusId: statuses.find((s) => s.category === 'done')!.id } });
  });

  it('Phase und Zeitraum: nur die Leitung, Ende nicht vor Beginn, Verlauf nennt die Phase', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p).toMatchObject({ phase: 'active', startDate: null, endDate: null });
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { startDate: '2026-07-10', endDate: '2026-07-01' } })).status).toBe(422);
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { phase: 'done' } })).status).toBe(403);
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { phase: 'planned', startDate: addDays(today, -14), endDate: addDays(today, 60) } });
    expect(r.data).toMatchObject({ phase: 'planned', startDate: addDays(today, -14), endDate: addDays(today, 60) });
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action?: string; name?: string } }[];
    expect(act.some((a) => a.meta.action === 'phase' && a.meta.name === 'planned')).toBe(true);
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: r.data.version, patch: { phase: 'active' } });
  });

  it('Lobby-Karte: Verzug, nächster offener Meilenstein, Leitung', async () => {
    const c = await card(ana, pid);
    expect(c).toMatchObject({ phase: 'active', overdueTasks: 1, nextMilestone: { title: 'Programm steht', dueDate: addDays(today, 5) } });
    expect(c.leads).toEqual([{ userId: ana.id, name: 'ana' }]);
    expect((await card(ben, other)).leads.map((l: { name: string }) => l.name)).toEqual(['ben']);
  });

  it('Zeitachse: nur eigene Projekte, Spanne und Meilensteine (auch erledigte), keine Vorlagen', async () => {
    const tpl = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vorlage' })).data;
    await as(ana).patch(`/api/projects/${tpl.id}`, { opId: op(), expectedVersion: tpl.version, patch: { template: true } });
    const pf = (await as(ana).get(`/api/workspaces/${ws}/portfolio`)).data;
    expect(pf.today).toBe(today);
    expect(pf.items.map((x: { projectId: string }) => x.projectId)).toEqual([pid]); // nicht Bens Projekt, keine Vorlage
    const row = pf.items[0];
    expect(row).toMatchObject({ first: addDays(today, -30), last: addDays(today, 40) });
    expect(row.milestones.map((m: { title: string; done: boolean }) => [m.title, m.done])).toEqual([
      ['Kickoff', true],
      ['Programm steht', false],
      ['Anmeldung schließen', false],
    ]);
    expect((await as(ana).get(`/api/workspaces/00000000-0000-0000-0000-000000000000/portfolio`)).status).toBe(404);
  });

  it('Gast auf einer Aufgabe: Karte und Zeitachse zeigen nur diese', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'view', wholeProject: false, taskIds: [ids['Anmeldung schließen']] });
    const acc = await client(app).post(`/api/invitations/${r.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    tara = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
    const c = await card(tara, pid);
    expect(c).toMatchObject({ overdueTasks: 0, nextMilestone: { title: 'Anmeldung schließen' }, health: null });
    const pf = (await as(tara).get(`/api/workspaces/${ws}/portfolio`)).data;
    expect(pf.items).toHaveLength(1);
    expect(pf.items[0]).toMatchObject({ first: addDays(today, 20), last: addDays(today, 20) });
    expect(pf.items[0].milestones.map((m: { title: string }) => m.title)).toEqual(['Anmeldung schließen']);
  });

  it('Duplizieren: Kopie beginnt „geplant“, Zeitraum wandert mit dem neuen Starttermin', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { startDate: '2026-07-01', endDate: '2026-07-31' } });
    // erster Aufgabentermin: heute − 30 → neuer Start 30 Tage später verschiebt alles um +30
    const shiftTo = addDays(addDays(today, -30), 30);
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Sommercamp 2027', shiftTo })).data;
    expect(copy).toMatchObject({ phase: 'planned', startDate: '2026-07-31', endDate: '2026-08-30' });
    const plain = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Ohne Termin' })).data;
    expect(plain).toMatchObject({ phase: 'planned', startDate: null, endDate: null });
  });
});
