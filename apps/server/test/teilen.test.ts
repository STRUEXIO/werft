import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Person = { name: string; level: string | null; reason: string; areaName: string | null };

/**
 * Briefing „Arbeitsfreude“ Etappe C5 (AF26): Empfängervorschau zeigt die tatsächliche Sicht – Mitglied, verborgener
 * Bereich, Gast auf einer Aufgabe, Gast außerhalb – und erteilt selbst keine Rechte. Personen sieht nur die Leitung.
 */
dbDescribe('Teilen mit Empfängervorschau', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cara: User;
  let tara: User;
  let pid: string;
  let secret: string;
  const tasks: Record<string, string> = {};
  const as = (u: User) => client(app, u.cookie);
  const audience = (u: User, kind: string, id: string) => as(u).get(`/api/projects/${pid}/audience?kind=${kind}&id=${id}`);
  const byName = (people: Person[]) => Object.fromEntries(people.map((p) => [p.name.split(' ')[0]!.toLowerCase(), p]));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    secret = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: secret, name: 'Finanzen' });
    const area = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items.find((a: { id: string }) => a.id === secret);
    await as(ana).patch(`/api/areas/${secret}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    await as(ana).put(`/api/areas/${secret}/members/${ben.id}`, { opId: op(), role: 'member' });
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Budget', areaId: secret })).data.id;
    tasks.stand = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand planen' })).data.id;
    tasks.flyer = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer drucken' })).data.id;
    tasks.budget = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Budget prüfen', listId: list })).data.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'comment', wholeProject: false, taskIds: [tasks.stand] });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara Gast', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    tara = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Leitung sieht die tatsächliche Sicht je Person', async () => {
    const stand = await audience(ana, 'task', tasks.stand!);
    expect(stand.status).toBe(200);
    const s = byName(stand.data.people);
    expect(s.ana).toMatchObject({ level: 'edit', reason: 'lead' });
    expect(s.ben).toMatchObject({ level: 'edit', reason: 'member' });
    expect(s.tara).toMatchObject({ level: 'comment', reason: 'guest-task' });
    expect(stand.data).toMatchObject({ title: 'Stand planen', linkable: true, sharing: 'members' });

    const flyer = byName((await audience(ana, 'task', tasks.flyer!)).data.people);
    expect(flyer.tara).toMatchObject({ level: null, reason: 'guest-outside' });

    const budget = await audience(ana, 'task', tasks.budget!);
    const b = byName(budget.data.people);
    expect(b.ben).toMatchObject({ level: 'edit', reason: 'member' });
    expect(b.cara).toMatchObject({ level: null, reason: 'area-hidden', areaName: 'Finanzen' });
    expect(budget.data.linkable).toBe(false);

    // Abgleich mit der echten Sicht der Personen
    expect((await as(cara).get(`/api/tasks/${tasks.budget}`)).status).toBe(404);
    expect((await as(tara).get(`/api/tasks/${tasks.stand}`)).status).toBe(200);
    expect((await as(tara).get(`/api/tasks/${tasks.flyer}`)).status).toBe(404);
  });

  it('Mitglieder sehen keine Personenliste, Gäste und Unbefugte gar nichts; die Vorschau ändert nichts', async () => {
    const m = await audience(ben, 'task', tasks.stand!);
    expect(m.status).toBe(200);
    expect(m.data.people).toBeNull();
    expect((await audience(cara, 'task', tasks.budget!)).status).toBe(404);
    expect((await audience(tara, 'task', tasks.stand!)).status).toBe(404);
    expect((await audience(ana, 'task', randomUUID())).status).toBe(404);
    expect((await audience(ana, 'nope', tasks.stand!)).status).toBe(404);
    expect((await as(ana).get(`/api/projects/${pid}/shares`)).data.items).toEqual([]);
  });
});
