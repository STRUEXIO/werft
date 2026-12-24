import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0210: Privater Bereich „Für mich“ – sichtbar nur für die Person, der er gehört. Die Projektleitung, die
 * Administration und andere Mitglieder sehen weder Bereich noch Inhalte (Direktaufruf, Listen, Suche, Verlauf).
 * Nur oben, ohne Team und Unterbereiche, höchstens einer je Person. Nichts, was anderen zugewiesen ist oder von
 * anderen stammt, verschwindet darin. Auflösen bringt die Inhalte nach „Allgemein“ (Rückweg).
 */
dbDescribe('Private Bereiche', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: User; // Administration, nicht im Projekt
  let ana: User; // Projektleitung
  let ben: User; // Mitglied, besitzt den privaten Bereich
  let pid: string;
  let priv: { id: string; version: number };
  let privList: string;
  let general: string;
  let task: { id: string };
  let page: { id: string };
  let topic: string;
  const as = (u: User) => client(app, u.cookie);
  const areaIds = async (u: User) => ((await as(u).get(`/api/projects/${pid}/areas`)).data.items as { id: string }[]).map((a) => a.id);
  const titles = async (u: User) => ((await as(u).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[]).map((x) => x.title);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, s.workspaceId, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Werkstatt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'talk', 'docs', 'files'] } });
    general = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
  });

  it('Mitglied legt „Für mich“ an – privat, oben, ohne Team; höchstens einer je Person', async () => {
    const r = await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ visibility: 'private', ownerId: ben.id, parentId: null, members: [] });
    priv = r.data;
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Noch einer', private: true })).status).toBe(422);
    // nur oberste Ebene
    const top = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik' })).data;
    expect((await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Privat unten', parentId: top.id, private: true })).status).toBe(422);
    // die Leitung darf ihren eigenen privaten Bereich haben
    expect((await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Anas Notizen', private: true })).status).toBe(201);
  });

  it('Keine Unterbereiche, kein Team, kein Umschalten, nicht unter andere Bereiche', async () => {
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Unterbereich', parentId: priv.id })).status).toBe(422);
    expect((await as(ben).put(`/api/areas/${priv.id}/members/${ana.id}`, { opId: op(), role: 'member' })).status).toBe(422);
    expect((await as(ben).patch(`/api/areas/${priv.id}`, { opId: op(), expectedVersion: priv.version, patch: { visibility: 'project' } })).status).toBe(422);
    const r = await as(ben).patch(`/api/areas/${priv.id}`, { opId: op(), expectedVersion: priv.version, patch: { name: 'Meine Merkzettel' } });
    expect(r.status).toBe(200);
    priv = r.data;
  });

  it('Inhalte darin sieht nur die Besitzerin – nicht die Leitung, nicht die Administration', async () => {
    privList = (await as(ben).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Merken', areaId: priv.id })).data.id;
    task = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zahnarzttermin verschieben', listId: privList })).data;
    page = (await as(ben).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Gedächtnisstütze Fördermittel', areaId: priv.id })).data;
    topic = randomUUID();
    expect((await as(ben).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Idee Sommerkurs', body: 'nur für mich', areaId: priv.id })).status).toBe(201);

    expect(await areaIds(ben)).toContain(priv.id);
    expect(await titles(ben)).toContain('Zahnarzttermin verschieben');
    expect((await as(ben).get(`/api/tasks/${task.id}`)).status).toBe(200);

    // Leitung: Bereich, Liste, Aufgabe, Notiz, Gespräch unbekannt
    expect(await areaIds(ana)).not.toContain(priv.id);
    expect(((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists as { id: string }[]).map((l) => l.id)).not.toContain(privList);
    expect(await titles(ana)).not.toContain('Zahnarzttermin verschieben');
    expect((await as(ana).get(`/api/tasks/${task.id}`)).status).toBe(404);
    expect((await as(ana).get(`/api/pages/${page.id}`)).status).toBe(404);
    expect((await as(ana).get(`/api/topics/${topic}`)).status).toBe(404);
    expect((await as(ana).patch(`/api/areas/${priv.id}`, { opId: op(), expectedVersion: priv.version, patch: { name: 'x' } })).status).toBe(404);
    expect((await as(ana).del(`/api/areas/${priv.id}`, { opId: op() })).status).toBe(404);
    for (const q of ['Zahnarzt', 'Ged%C3%A4chtnis', 'Sommerkurs']) expect(JSON.stringify((await as(ana).get(`/api/search?q=${q}`)).data)).not.toMatch(/Zahnarzt|Gedächtnis|Sommerkurs/);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data ?? {});
    for (const x of ['Zahnarzt', 'Gedächtnis', 'Sommerkurs', 'Meine Merkzettel']) expect(act).not.toContain(x);

    // Administration ohne Projektmitgliedschaft: wie bisher nichts
    expect((await as(admin).get(`/api/tasks/${task.id}`)).status).toBe(404);
    expect((await as(admin).get(`/api/projects/${pid}/areas`)).status).toBe(404);

    // die Besitzerin sieht den privaten Bereich der Leitung ebenso wenig
    expect(((await as(ben).get(`/api/projects/${pid}/areas`)).data.items as { name: string }[]).map((a) => a.name)).not.toContain('Anas Notizen');
  });

  it('Zuständig nur die Besitzerin; Aufgaben anderer wandern nicht hinein', async () => {
    expect((await as(ben).patch(`/api/tasks/${task.id}/assignees`, { opId: op(), add: [ana.id], remove: [] })).status).toBe(422);
    expect((await as(ben).patch(`/api/tasks/${task.id}/assignees`, { opId: op(), add: [ben.id], remove: [] })).status).toBe(200);

    // Aufgabe, die Ana zugewiesen ist, kann Ben nicht in seinen privaten Bereich holen
    const shared = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Material bestellen', listId: general })).data;
    await as(ana).patch(`/api/tasks/${shared.id}/assignees`, { opId: op(), add: [ana.id], remove: [] });
    const cur = (await as(ben).get(`/api/tasks/${shared.id}`)).data;
    expect((await as(ben).post(`/api/tasks/${shared.id}/move`, { opId: op(), expectedVersion: cur.version, listId: privList })).status).toBe(422);
    expect(await titles(ana)).toContain('Material bestellen');

    // eigene, nicht zugewiesene Aufgabe darf hinein
    const own = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Notiz an mich', listId: general })).data;
    expect((await as(ben).post(`/api/tasks/${own.id}/move`, { opId: op(), expectedVersion: own.version, listId: privList })).status).toBe(200);
    expect(await titles(ana)).not.toContain('Notiz an mich');

    // Gespräch mit Beiträgen anderer bleibt draußen
    const t2 = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: t2, title: 'Gemeinsame Planung', body: 'Was meint ihr?' });
    expect((await as(ben).put(`/api/topics/${t2}/area`, { opId: op(), areaId: priv.id })).status).toBe(422);
  });

  it('Auflösen bringt die Inhalte nach „Allgemein“ – dann sieht sie wieder das Projekt', async () => {
    expect((await as(ben).del(`/api/areas/${priv.id}`, { opId: op() })).status).toBe(200);
    expect(await titles(ana)).toEqual(expect.arrayContaining(['Zahnarzttermin verschieben', 'Notiz an mich']));
    expect((await as(ana).get(`/api/pages/${page.id}`)).status).toBe(200);
    // im Verlauf steht der Name des privaten Bereichs auch nach dem Auflösen nicht
    expect(JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data ?? {})).not.toContain('Meine Merkzettel');
    // danach darf Ben wieder einen anlegen
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).status).toBe(201);
  });
});
