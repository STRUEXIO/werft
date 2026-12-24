import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number };

/**
 * Paket P21 „Gäste feiner“: Gäste auf einzelne Aufgaben, Gastrolle „nur zugewiesene Aufgaben“, Namen entfernter
 * Gäste als Schnappschuss, „Als Gast ansehen“ für die Projektleitung.
 */
dbDescribe('Gäste auf Aufgabenebene', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let tara: User;
  let otto: User;
  let pid: string;
  let technik: string;
  let personal: string;
  const T: Record<string, Task> = {};
  const as = (u: User) => client(app, u.cookie);
  const titles = async (u: User, qs = 'state=all') => ((await as(u).get(`/api/projects/${pid}/table?${qs}`)).data.items as Task[]).map((x) => x.title).sort();
  const acceptAsNew = async (acceptUrl: string, name: string): Promise<User> => {
    const acc = await client(app).post(`/api/invitations/${acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  };
  const viewAs = (u: User, guest: string, path: string, method = 'GET') =>
    Promise.resolve(app.request(path, { method, headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-als': guest, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify({ opId: op(), title: 'x' }) })).then(
      async (r) => ({ status: r.status, data: await r.json().catch(() => null) }),
    );

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    technik = randomUUID();
    personal = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: technik, name: 'Technik' });
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: personal, name: 'Personal' });
    const listT = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Technik-Liste', areaId: technik })).data.id;
    const listP = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Personal-Liste', areaId: personal })).data.id;
    const mk = async (title: string, extra: Record<string, unknown> = {}) => (T[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data);
    await mk('Busse buchen', { dueDate: '2026-11-10' });
    await mk('Zelte zählen');
    await mk('Strom legen', { listId: listT });
    await mk('Licht prüfen', { listId: listT });
    await mk('Gehälter', { listId: listP });
    T.Unteraufgabe = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Angebote holen', parentId: T['Busse buchen']!.id })).data;
    await as(ana).post(`/api/tasks/${T['Busse buchen']!.id}/comments`, { opId: op(), body: 'Kommentar zu Bussen' });
    await as(ana).post(`/api/tasks/${T['Zelte zählen']!.id}/comments`, { opId: op(), body: 'Kommentar zu Zelten' });
    await as(ana).post(`/api/tasks/${T['Busse buchen']!.id}/checklist`, { opId: op(), text: 'Preise' });
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Packliste' });
    const areas = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items;
    const p = areas.find((a: { id: string }) => a.id === personal);
    await as(ana).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: p.version, patch: { visibility: 'team' } });
  });

  it('Gast nur für eine Aufgabe: sieht genau sie (mit Unteraufgabe, Kommentaren, Checkliste) – sonst nichts', async () => {
    // Aufgaben aus „nur fürs Team“ lassen sich nicht freigeben
    const bad = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'comment', wholeProject: false, taskIds: [T['Gehälter']!.id] });
    expect(bad.status).toBe(422);
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'comment', wholeProject: false, taskIds: [T['Busse buchen']!.id] });
    expect(r.status).toBe(201);
    expect(r.data.invitation).toMatchObject({ taskIds: [T['Busse buchen']!.id], wholeProject: false, areaIds: [] });
    tara = await acceptAsNew(r.data.acceptUrl, 'Tara Technikerin');
    const snap = (await as(tara).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.guest).toMatchObject({ access: 'comment', tasksOnly: true, onlyAssigned: false });
    expect(snap.lists.map((l: { name: string | null; openCount: number }) => `${l.name}:${l.openCount}`)).toEqual(['null:1']);
    expect(snap.areas).toEqual([]);
    expect(await titles(tara)).toEqual(['Busse buchen']);
    const page = (await as(tara).get(`/api/projects/${pid}/tasks?state=open`)).data.items.map((x: Task) => x.title);
    expect(page).toEqual(['Busse buchen']);
    expect((await as(tara).get(`/api/tasks/${T['Busse buchen']!.id}`)).status).toBe(200);
    expect((await as(tara).get(`/api/tasks/${T['Busse buchen']!.id}/subtasks`)).data.items.map((x: Task) => x.title)).toEqual(['Angebote holen']);
    expect((await as(tara).get(`/api/tasks/${T.Unteraufgabe!.id}`)).status).toBe(200);
    expect((await as(tara).get(`/api/tasks/${T['Busse buchen']!.id}/comments`)).data.items).toHaveLength(1);
    expect((await as(tara).get(`/api/tasks/${T['Busse buchen']!.id}/checklist`)).data.items).toHaveLength(1);
    expect((await as(tara).get(`/api/tasks/${T['Zelte zählen']!.id}`)).status).toBe(404);
    expect((await as(tara).get(`/api/tasks/${T['Strom legen']!.id}`)).status).toBe(404);
    expect((await as(tara).get(`/api/projects/${pid}/pages`)).data.items).toEqual([]);
    expect((await as(tara).get(`/api/projects/${pid}/calendar?from=2026-11-01&to=2026-11-30`)).data.items.map((x: Task) => x.title)).toEqual(['Busse buchen']);
    expect((await as(tara).get(`/api/search?q=en`)).data.tasks.map((x: { title: string }) => x.title).sort()).toEqual(['Angebote holen', 'Busse buchen']);
    // Verlauf: nur Ereignisse der freigegebenen Aufgabe
    const act = (await as(tara).get(`/api/projects/${pid}/activity`)).data.items as { meta: { title?: string } }[];
    expect(act.length).toBeGreaterThan(0);
    expect(act.every((a) => !a.meta.title || a.meta.title === 'Busse buchen' || a.meta.title === 'Angebote holen')).toBe(true);
    // Kommentieren geht (Stufe „Kommentieren“), an anderen Aufgaben nicht
    expect((await as(tara).post(`/api/tasks/${T['Busse buchen']!.id}/comments`, { opId: op(), body: 'Passt!' })).status).toBe(201);
    expect((await as(tara).post(`/api/tasks/${T['Zelte zählen']!.id}/comments`, { opId: op(), body: 'x' })).status).toBe(404);
    // Zuständig nur für die eigene freigegebene Aufgabe
    expect((await as(ana).patch(`/api/tasks/${T['Busse buchen']!.id}/assignees`, { opId: op(), add: [tara.id], remove: [] })).status).toBe(200);
    expect((await as(ana).patch(`/api/tasks/${T['Zelte zählen']!.id}/assignees`, { opId: op(), add: [tara.id], remove: [] })).status).toBe(422);
  });

  it('Freigabe aus den Aufgabendetails erweitern und entziehen; neue Unteraufgaben sind sofort sichtbar', async () => {
    const g = (await as(ana).put(`/api/projects/${pid}/guests/${tara.id}/tasks/${T['Strom legen']!.id}`, { opId: op(), on: true })).data;
    expect(g.tasks.map((x: Task) => x.title)).toEqual(['Busse buchen', 'Strom legen']);
    expect(await titles(tara)).toEqual(['Busse buchen', 'Strom legen']);
    expect((await as(tara).get(`/api/projects/${pid}/snapshot`)).data.lists).toHaveLength(2);
    expect((await as(ana).put(`/api/projects/${pid}/guests/${tara.id}/tasks/${T['Gehälter']!.id}`, { opId: op(), on: true })).status).toBe(422);
    expect((await as(ben).put(`/api/projects/${pid}/guests/${tara.id}/tasks/${T['Zelte zählen']!.id}`, { opId: op(), on: true })).status).toBe(403);
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kabeltrommel', parentId: T['Strom legen']!.id });
    expect((await as(tara).get(`/api/tasks/${T['Strom legen']!.id}/subtasks`)).data.items.map((x: Task) => x.title)).toEqual(['Kabeltrommel']);
    await as(ana).put(`/api/projects/${pid}/guests/${tara.id}/tasks/${T['Strom legen']!.id}`, { opId: op(), on: false });
    expect(await titles(tara)).toEqual(['Busse buchen']);
    // letzte Freigabe lässt sich nicht entziehen (dann Gast entfernen)
    expect((await as(ana).put(`/api/projects/${pid}/guests/${tara.id}/tasks/${T['Busse buchen']!.id}`, { opId: op(), on: false })).status).toBe(422);
  });

  it('Gastrolle „nur zugewiesene“: Seiten ja, Aufgaben nur eigene; Zuweisen öffnet, Hinweise nur zu Sichtbarem', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'otto@extern.test', access: 'edit', wholeProject: true, onlyAssigned: true, ownCreated: true });
    otto = await acceptAsNew(r.data.acceptUrl, 'Otto Orga');
    const snap = (await as(otto).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.guest).toMatchObject({ onlyAssigned: true, tasksOnly: false });
    expect(await titles(otto)).toEqual([]);
    expect((await as(otto).get(`/api/projects/${pid}/pages`)).data.items.map((x: { title: string }) => x.title)).toEqual(['Packliste']);
    // Erwähnung an einer fremden Aufgabe erreicht ihn nicht
    await as(ana).post(`/api/tasks/${T['Zelte zählen']!.id}/comments`, { opId: op(), body: `Hallo <@${otto.id}>` });
    expect((await as(otto).get('/api/notifications')).data.items).toEqual([]);
    // zuweisen → sichtbar, samt Hinweis
    await as(ana).patch(`/api/tasks/${T['Licht prüfen']!.id}/assignees`, { opId: op(), add: [otto.id], remove: [] });
    expect(await titles(otto)).toEqual(['Licht prüfen']);
    expect((await as(otto).get('/api/notifications')).data.items.map((n: { title: string }) => n.title)).toEqual(['Licht prüfen']);
    // selbst angelegt → sichtbar (ADR 0063: „auch selbst angelegte“ gewählt)
    const own = (await as(otto).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ottos Liste' })).data;
    expect(own.title).toBe('Ottos Liste');
    expect(await titles(otto)).toEqual(['Licht prüfen', 'Ottos Liste']);
    // Lobby zählt nur Sichtbares
    const card = (await as(otto).get(`/api/workspaces/${ws}/projects`)).data.items[0];
    expect(card.openTasks).toBe(2);
    // Verlauf zeigt keine fremden Aufgaben
    const act = (await as(otto).get(`/api/projects/${pid}/activity`)).data.items as { meta: { title?: string } }[];
    expect(act.some((a) => a.meta.title === 'Zelte zählen')).toBe(false);
    // Zuweisung entfernen → wieder weg
    await as(ana).patch(`/api/tasks/${T['Licht prüfen']!.id}/assignees`, { opId: op(), add: [], remove: [otto.id] });
    expect(await titles(otto)).toEqual(['Ottos Liste']);
  });

  it('Als Gast ansehen: Projektleitung sieht genau die Sicht des Gastes, ändern und verwalten geht nicht', async () => {
    const s = await viewAs(ana, tara.id, `/api/projects/${pid}/snapshot`);
    expect(s.status).toBe(200);
    expect(s.data.project).toMatchObject({ role: 'guest', preview: true, guest: { tasksOnly: true } });
    expect(s.data.members.every((m: { email: string }) => m.email === '')).toBe(true);
    const t = await viewAs(ana, tara.id, `/api/projects/${pid}/table?state=all`);
    expect(t.data.items.map((x: Task) => x.title)).toEqual(['Busse buchen']);
    expect((await viewAs(ana, tara.id, `/api/tasks/${T['Zelte zählen']!.id}`)).status).toBe(404);
    expect((await viewAs(ana, tara.id, `/api/projects/${pid}/tasks`, 'POST')).status).toBe(403);
    expect((await viewAs(ana, tara.id, `/api/projects/${pid}/guests`)).status).toBe(403);
    expect((await viewAs(ana, ben.id, `/api/projects/${pid}/snapshot`)).status).toBe(404);
    // Mitglieder (nicht Leitung) können die Vorschau nicht nutzen – der Kopf wird ignoriert
    const b = await viewAs(ben, tara.id, `/api/projects/${pid}/snapshot`);
    expect(b.data.project).toMatchObject({ role: 'member' });
    expect(b.data.project.preview).toBeUndefined();
  });

  it('Entfernte Gäste: Name bleibt als Schnappschuss (ohne Adresse); wer zurückkommt, ist kein „ehemals“ mehr', async () => {
    expect((await as(ana).del(`/api/projects/${pid}/members/${tara.id}`, { opId: op() })).status).toBe(200);
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.formerMembers).toEqual([{ userId: tara.id, name: 'Tara Technikerin', guest: true }]);
    expect(JSON.stringify(snap.formerMembers)).not.toContain('@');
    // Kommentar bleibt, Autor-ID zeigt auf den Schnappschuss
    const comments = (await as(ana).get(`/api/tasks/${T['Busse buchen']!.id}/comments`)).data.items as { authorId: string }[];
    expect(comments.some((c) => c.authorId === tara.id)).toBe(true);
    expect((await as(tara).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'view', wholeProject: true });
    expect((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.formerMembers).toEqual([]);
  });
});
