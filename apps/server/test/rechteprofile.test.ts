import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number; completedAt?: string | null };

/**
 * Entwicklerbericht „Vorlagen, Automationen und Rechte“, Etappe 2 – G17 Rechteprofile (ADR 0063): Stufe „Ausführen“
 * für Gäste und Mitglieder, „nur eigene Aufgaben“ (zugewiesen, wahlweise selbst angelegt), „Material des Bereichs“ –
 * durchgesetzt auf allen Lesewegen.
 */
dbDescribe('Rechteprofile (G17)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cleo: User;
  let gast: User;
  let pid: string;
  let aufbau: string;
  const T: Record<string, Task> = {};
  const as = (u: User) => client(app, u.cookie);
  const titles = async (u: User) => ((await as(u).get(`/api/projects/${pid}/table?state=all`)).data.items as Task[]).map((x) => x.title).sort();
  const fresh = async (title: string) => (await as(ana).get(`/api/tasks/${T[title]!.id}`)).data as Task;
  const memberVersion = async (u: User) => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === u.id)!.version;
  const setProfile = async (u: User, profile: unknown) => as(ana).patch(`/api/projects/${pid}/members/${u.id}`, { opId: op(), expectedVersion: await memberVersion(u), patch: { profile } });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, admin, ws, 'cleo@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'talk', 'files'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: cleo.id });
    aufbau = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: aufbau, name: 'Aufbau' });
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Aufbau-Liste', areaId: aufbau })).data.id;
    const mk = async (title: string, extra: Record<string, unknown> = {}) => (T[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId: list, ...extra })).data);
    await mk('Zelt aufbauen', { assigneeIds: [ben.id] });
    await mk('Bühne prüfen');
    await mk('Strom legen', { assigneeIds: [cleo.id] });
    await as(ana).post(`/api/tasks/${T['Zelt aufbauen']!.id}/checklist`, { opId: op(), text: 'Heringe' });
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Aufbauplan', areaId: aufbau });
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Wetter', body: 'Regen?', areaId: aufbau });
  });

  it('Gast mit „Ausführen“: erledigt, setzt Status, hakt ab – ändert sonst nichts', async () => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'execute', wholeProject: true });
    expect(inv.status).toBe(201);
    expect(inv.data.invitation).toMatchObject({ access: 'execute', ownCreated: false, material: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hanna Helferin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gast = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
    const snap = (await as(gast).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.guest).toMatchObject({ access: 'execute', material: true });
    const t = await fresh('Bühne prüfen');
    expect((await as(gast).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Anders' } })).status).toBe(403);
    expect((await as(gast).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true, dueDate: '2026-12-01' } })).status).toBe(403);
    const done = await as(gast).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } });
    expect(done.status).toBe(200);
    expect(done.data.completedAt).toBeTruthy();
    expect((await as(gast).post(`/api/tasks/${t.id}/reopen`, { opId: op(), expectedVersion: done.data.version })).status).toBe(200);
    expect((await as(gast).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Neu' })).status).toBe(403);
    const item = (await as(gast).get(`/api/tasks/${T['Zelt aufbauen']!.id}/checklist`)).data.items[0];
    expect((await as(gast).patch(`/api/checklist/${item.id}`, { opId: op(), expectedVersion: item.version, patch: { text: 'X' } })).status).toBe(403);
    expect((await as(gast).patch(`/api/checklist/${item.id}`, { opId: op(), expectedVersion: item.version, patch: { done: true } })).status).toBe(200);
    expect((await as(gast).post(`/api/tasks/${t.id}/comments`, { opId: op(), body: 'Erledigt bis Mittag' })).status).toBe(201);
    expect((await as(gast).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [gast.id] })).status).toBe(403);
  });

  it('Gast: Material aus – Aufgaben und Listen bleiben, Notizen und Gespräche verschwinden', async () => {
    const g = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests.find((x: { userId: string }) => x.userId === gast.id);
    expect(g).toMatchObject({ material: true, ownCreated: false });
    const r = await as(ana).patch(`/api/projects/${pid}/guests/${gast.id}`, { opId: op(), expectedVersion: g.version, patch: { material: false } });
    expect(r.status).toBe(200);
    expect(r.data.material).toBe(false);
    expect(await titles(gast)).toEqual(['Bühne prüfen', 'Strom legen', 'Zelt aufbauen']);
    const snap = (await as(gast).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.guest).toMatchObject({ wholeProject: true, material: false });
    expect(snap.lists.map((l: { name: string | null }) => l.name)).toContain('Aufbau-Liste');
    expect(snap.areas.map((a: { name: string }) => a.name)).toEqual(['Aufbau']);
    expect((await as(gast).get(`/api/projects/${pid}/pages`)).data.items).toEqual([]);
    expect((await as(gast).get(`/api/projects/${pid}/topics`)).data.items ?? []).toEqual([]);
    expect((await as(gast).get(`/api/search?q=Aufbauplan`)).data.pages ?? []).toEqual([]);
  });

  it('Mitglied mit Profil: Ausführen + nur zugewiesene + ohne Material', async () => {
    expect(await titles(ben)).toEqual(['Bühne prüfen', 'Strom legen', 'Zelt aufbauen']);
    const r = await setProfile(ben, { access: 'execute', onlyAssigned: true, ownCreated: false, material: false });
    expect(r.status).toBe(200);
    expect(r.data.profile).toEqual({ access: 'execute', onlyAssigned: true, ownCreated: false, material: false, intake: 'all' });
    expect(await titles(ben)).toEqual(['Zelt aufbauen']);
    const snap = (await as(ben).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.limits).toEqual({ access: 'execute', onlyAssigned: true, ownCreated: false, material: false, intake: 'all' });
    expect(snap.lists.map((l: { name: string | null }) => l.name)).toContain('Aufbau-Liste');
    expect((await as(ben).get(`/api/tasks/${T['Strom legen']!.id}`)).status).toBe(404);
    expect((await as(ben).get(`/api/projects/${pid}/pages`)).data.items).toEqual([]);
    expect((await as(ben).get(`/api/search?q=Strom`)).data.tasks).toEqual([]);
    const t = await fresh('Zelt aufbauen');
    expect((await as(ben).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'X' } })).status).toBe(403);
    expect((await as(ben).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: true } })).status).toBe(200);
    // Verwaltung bleibt verboten
    expect((await as(ben).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Eigene' })).status).toBe(403);
    // neue Zuweisung macht die Aufgabe sichtbar
    const b = await fresh('Bühne prüfen');
    await as(ana).patch(`/api/tasks/${b.id}/assignees`, { opId: op(), add: [ben.id] });
    expect(await titles(ben)).toEqual(['Bühne prüfen', 'Zelt aufbauen']);
    // Profil entfernen: wieder alles
    expect((await setProfile(ben, null)).data.profile).toBeUndefined();
    expect(await titles(ben)).toEqual(['Bühne prüfen', 'Strom legen', 'Zelt aufbauen']);
    expect((await as(ben).get(`/api/projects/${pid}/pages`)).data.items).toHaveLength(1);
  });

  it('„auch selbst angelegte“ ist wählbar', async () => {
    await setProfile(cleo, { access: 'edit', onlyAssigned: true, ownCreated: false, material: true });
    const mine = (await as(cleo).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Cleos Idee' })).data as Task;
    expect(await titles(cleo)).toEqual(['Strom legen']);
    expect((await as(cleo).get(`/api/tasks/${mine.id}`)).status).toBe(404);
    // Material bleibt sichtbar
    expect((await as(cleo).get(`/api/projects/${pid}/pages`)).data.items).toHaveLength(1);
    await setProfile(cleo, { access: 'edit', onlyAssigned: true, ownCreated: true, material: true });
    expect(await titles(cleo)).toEqual(['Cleos Idee', 'Strom legen']);
  });

  it('Profil nur für Mitglieder; Leitung wird nie eingeschränkt', async () => {
    const lead = { data: { items: (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members } };
    const me = lead.data.items.find((m: { userId: string }) => m.userId === ana.id);
    const r = await as(ana).patch(`/api/projects/${pid}/members/${ana.id}`, { opId: op(), expectedVersion: me.version, patch: { profile: { access: 'view', onlyAssigned: false, ownCreated: false, material: true } } });
    expect(r.status).toBe(422);
  });
});
