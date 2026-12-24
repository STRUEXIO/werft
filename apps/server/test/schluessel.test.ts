import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Paket P25: Aufgaben-Schlüssel (KURS-42) und gespeicherte Ansichten. Nummern vergibt die Datenbank auf allen Wegen;
 * Kürzel sind im Workspace eindeutig, frühere bleiben als Verweis gültig; Auflösen nur für Sichtbares.
 */
dbDescribe('Aufgaben-Schlüssel und gespeicherte Ansichten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let fremd: User;
  let tara: User;
  let fremdWs: string;
  let pid: string;
  const t: Record<string, { id: string; number: number; version: number }> = {};
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    // anderer Workspace
    const other = await as({ cookie: admin, id: '' }).post('/api/workspaces', { opId: op(), name: 'Fremd' });
    fremd = await inviteNewUser(app, admin, other.data.workspace.id, 'fremd@werft.test');
    fremdWs = other.data.workspace.id;
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    for (const title of ['Busse buchen', 'Zelte zählen', 'Programm']) t[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
  });

  it('Kürzel aus dem Namen, eindeutig im Workspace; Nummern laufen je Projekt, auch für Unteraufgaben und Massenanlage', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect(p.key).toBe('SOMM');
    const p2 = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    expect(p2.key).toBe('SOMM2');
    expect(['Busse buchen', 'Zelte zählen', 'Programm'].map((x) => t[x]!.number)).toEqual([1, 2, 3]);
    const sub = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Reisebus', parentId: t['Busse buchen']!.id })).data;
    expect(sub.number).toBe(4);
    const first = (await as(ben).post(`/api/projects/${p2.id}/tasks`, { opId: op(), title: 'Grill' })).data;
    expect(first.number).toBe(1); // je Projekt ab 1
    const lists = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists;
    const bulk = await as(ana).post(`/api/projects/${pid}/tasks/bulk`, { opId: op(), listId: lists[0].id, titles: ['A', 'B'] });
    expect(bulk.data.items.map((x: { number: number }) => x.number)).toEqual([5, 6]);
  });

  it('Tabelle: Suche nach Nummer oder Schlüssel, Sortieren nach Nummer', async () => {
    const find = async (q: string) => ((await as(ana).get(`/api/projects/${pid}/table?q=${encodeURIComponent(q)}`)).data.items as { title: string }[]).map((x) => x.title);
    expect(await find('SOMM-2')).toEqual(['Zelte zählen']);
    expect(await find('#3')).toEqual(['Programm']);
    expect(await find('zelte')).toEqual(['Zelte zählen']);
    const sorted = (await as(ana).get(`/api/projects/${pid}/table?sort=number&dir=desc`)).data.items as { number: number }[];
    expect(sorted.map((x) => x.number)).toEqual([6, 5, 3, 2, 1]);
  });

  it('Auflösen und Befehlspalette: genauer Schlüssel vorn, über alle Workspaces der Person, sonst 404', async () => {
    expect((await as(ben).get('/api/keys/somm-2')).data).toEqual({ projectId: pid, taskId: t['Zelte zählen']!.id });
    expect((await as(ben).get('/api/keys/SOMM-99')).status).toBe(404);
    expect((await as(ben).get('/api/keys/quatsch')).status).toBe(404);
    expect((await as(fremd).get('/api/keys/SOMM-2')).status).toBe(404);
    // gleiches Kürzel in einem anderen Workspace ist erlaubt – und löst sich dort auf die eigene Aufgabe auf
    const fp = (await as(fremd).post(`/api/workspaces/${fremdWs}/projects`, { opId: op(), name: 'Sommer' })).data;
    expect(fp.key).toBe('SOMM');
    const ft = (await as(fremd).post(`/api/projects/${fp.id}/tasks`, { opId: op(), title: 'Eigenes' })).data;
    expect((await as(fremd).get('/api/keys/SOMM-1')).data.taskId).toBe(ft.id);
    const s = (await as(ben).get('/api/search?q=SOMM-1')).data.tasks;
    expect(s[0]).toMatchObject({ key: 'SOMM-1', title: 'Busse buchen' });
  });

  it('Kürzel ändern: nur Leitung, Format, eindeutig; das alte bleibt als Verweis gültig und wird nicht neu vergeben', async () => {
    let p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: '1AB' } })).status).toBe(400);
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'somm2' } })).status).toBe(422);
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'CAMP' } })).status).toBe(403);
    p = (await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { key: 'camp' } })).data;
    expect(p.key).toBe('CAMP');
    expect((await as(ben).get('/api/keys/CAMP-2')).data.taskId).toBe(t['Zelte zählen']!.id);
    expect((await as(ben).get('/api/keys/SOMM-2')).data.taskId).toBe(t['Zelte zählen']!.id);
    expect((await as(ben).get('/api/search?q=somm-3')).data.tasks[0]).toMatchObject({ key: 'CAMP-3' });
    // „SOMM“ ist weiter belegt
    const p3 = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerakademie' })).data;
    expect(p3.key).toBe('SOMM3');
  });

  it('Gast sieht nur seine Aufgabe – Schlüssel anderer Aufgaben lösen sich nicht auf', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'view', wholeProject: false, taskIds: [t['Programm']!.id] });
    const acc = await client(app).post(`/api/invitations/${r.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    tara = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
    expect((await as(tara).get('/api/keys/CAMP-3')).status).toBe(200);
    expect((await as(tara).get('/api/keys/CAMP-2')).status).toBe(404);
  });

  it('Duplizieren: neues Kürzel, Nummern ab 1', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Camp 2027' })).data;
    expect(copy.key).toBe('CAMP2'); // „CAMP“ ist vergeben
    const items = (await as(ana).get(`/api/projects/${copy.id}/table?sort=number&state=all`)).data.items as { number: number }[];
    expect(items.map((x) => x.number)).toEqual([1, 2, 3, 4, 5]);
  });

  it('Ansichten: persönlich und geteilt; Rechte für Eigentümer und Leitung; Gäste nur für sich', async () => {
    const mine = (await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Meine Überfälligen', filters: { assignee: 'me', due: 'overdue' } })).data;
    expect(mine).toMatchObject({ name: 'Meine Überfälligen', shared: false, mine: true, filters: { assignee: 'me', due: 'overdue' } });
    const team = (await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Meilensteine', filters: { milestones: true, sort: 'due' }, shared: true })).data;
    expect((await as(ben).post(`/api/projects/${pid}/views`, { opId: op(), name: 'X', filters: { quatsch: 1 } })).status).toBe(400);
    const anaViews = (await as(ana).get(`/api/projects/${pid}/views`)).data.items as { id: string; mine: boolean }[];
    expect(anaViews.map((v) => v.id)).toEqual([team.id]); // Bens persönliche nicht
    expect(anaViews[0]!.mine).toBe(true); // Leitung darf geteilte ändern
    expect((await as(ana).patch(`/api/views/${mine.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })).status).toBe(404);
    expect((await as(ana).patch(`/api/views/${team.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'Meilensteine (Team)' } })).data.name).toBe('Meilensteine (Team)');
    expect((await as(ana).patch(`/api/views/${team.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'alt' } })).status).toBe(409);
    // Ana (Leitung) teilt eine Ansicht; Ben (Mitglied) darf sie nicht ändern
    const lead = (await as(ana).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Leitung', filters: {}, shared: true })).data;
    expect((await as(ben).patch(`/api/views/${lead.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })).status).toBe(403);
    expect((await as(ben).del(`/api/views/${lead.id}`, { opId: op() })).status).toBe(403);
    // Gast: nur persönlich, teilen wird ignoriert
    const g = await as(tara).post(`/api/projects/${pid}/views`, { opId: op(), name: 'Gast', filters: {}, shared: true });
    expect(g.status).toBe(201);
    expect(g.data.shared).toBe(false);
    expect(((await as(tara).get(`/api/projects/${pid}/views`)).data.items as { name: string }[]).map((v) => v.name).sort()).toEqual(['Gast', 'Leitung', 'Meilensteine (Team)']);
    // löschen
    expect((await as(ben).del(`/api/views/${mine.id}`, { opId: op() })).status).toBe(200);
    expect(((await as(ben).get(`/api/projects/${pid}/views`)).data.items as { id: string }[]).some((v) => v.id === mine.id)).toBe(false);
  });
});
