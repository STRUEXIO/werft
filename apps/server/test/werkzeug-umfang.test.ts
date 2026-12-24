import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seesEvent, toolOfPath, type Access } from '../src/modules/access/service.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { resetRateLimits } from '../src/platform/ratelimit.js';

type User = { cookie: string; id: string };

/**
 * ADR 0235: Werkzeuge und Umfang für Gäste und Projektlinks. Ein Gast (oder Linkgast) sieht nur die freigegebenen
 * Werkzeuge – über keinen Weg (Werkzeugleiste, Einzelabruf, Listen, Suche, Verlauf, Zusammenhänge, Hinweise) kommt er an
 * Inhalte der anderen. Projektlinks lassen sich auf Bereiche begrenzen.
 */
dbDescribe('Werkzeuge und Umfang für Gäste und Projektlinks (ADR 0235)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let pid: string;
  let admin: string;
  let ws: string;
  const ids = {} as Record<string, string>;
  const as = (u: User) => client(app, u.cookie);
  const anon = () => client(app);
  const json = JSON.stringify;

  async function acceptAsNew(acceptUrl: string, name: string): Promise<User> {
    const acc = await anon().post(`/api/invitations/${acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    expect(acc.status).toBe(201);
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  }
  async function invite(email: string, body: object): Promise<User> {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email, access: 'edit', ...body });
    expect(r.status).toBe(201);
    return acceptAsNew(r.data.acceptUrl, email.split('@')[0]!);
  }
  /** Inhalte je Bereich: Liste+Aufgabe, Seite, Ordner+Datei-Ordner, Thema, Journal, Termin */
  async function content(prefix: string, areaId: string | null) {
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: `${prefix}Liste`, areaId })).data.id;
    ids[`${prefix}task`] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: `${prefix}Aufgabe`, listId: list })).data.id;
    ids[`${prefix}page`] = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: `${prefix}Seite`, areaId })).data.id;
    ids[`${prefix}folder`] = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: `${prefix}Ordner`, areaId })).data.id;
    ids[`${prefix}topic`] = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: ids[`${prefix}topic`], title: `${prefix}Thema`, body: 'Text', areaId })).status).toBe(201);
    ids[`${prefix}journal`] = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/journal`, { opId: op(), id: ids[`${prefix}journal`], title: `${prefix}Journal`, kind: 'update', occurredOn: '2026-11-15', areaId, body: '', bodyDoc: null, attachmentIds: [] })).status).toBe(201);
    ids[`${prefix}event`] = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ids[`${prefix}event`], title: `${prefix}Termin`, areaId, when: { allDay: true, startDay: '2027-03-15' } })).status).toBe(201);
  }

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kommunikation' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs', 'talk', 'journal', 'events', 'approvals', 'goals', 'intake', 'budget', 'people', 'resources'] } });
    ids.digilog = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Digilog' })).data.id;
    ids.presse = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Presse' })).data.id;
    await content('DIG-', ids.digilog!);
    await content('PRE-', ids.presse!);
  });
  beforeEach(() => resetRateLimits());

  it('Gast mit „Aufgaben und Notizen“ in einem Bereich: Werkzeugleiste, Wege und Suche zeigen nur das', async () => {
    const g = await invite('referent@extern.test', { wholeProject: false, areaIds: [ids.digilog], tools: ['docs'] });
    const snap = (await as(g).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual(['docs']);
    expect(snap.project.guest).toMatchObject({ tools: ['docs'], material: true });
    expect(snap.areas.map((a: { name: string }) => a.name)).toEqual(['Digilog']);
    // freigegeben: Aufgaben und Notizen des Bereichs
    expect((await as(g).get(`/api/tasks/${ids['DIG-task']}`)).status).toBe(200);
    expect((await as(g).get(`/api/pages/${ids['DIG-page']}`)).status).toBe(200);
    expect(json((await as(g).get(`/api/projects/${pid}/pages`)).data)).toContain('DIG-Seite');
    // nicht freigegeben: andere Werkzeuge – weder Liste noch Einzelabruf
    for (const path of [`/api/projects/${pid}/folders`, `/api/projects/${pid}/files/query`, `/api/projects/${pid}/topics`, `/api/projects/${pid}/chat`, `/api/projects/${pid}/journal`, `/api/projects/${pid}/events`, `/api/projects/${pid}/register`, `/api/projects/${pid}/overview`])
      expect([path, (await as(g).get(path)).status]).toEqual([path, 404]);
    for (const path of [`/api/folders/${ids['DIG-folder']}`, `/api/topics/${ids['DIG-topic']}`, `/api/journal/${ids['DIG-journal']}`, `/api/events/${ids['DIG-event']}`])
      expect([path, (await as(g).get(path)).status]).toEqual([path, 404]);
    // Aufgabenwege, die Ablage-Dateien auflisten, bleiben leer
    expect((await as(g).get(`/api/tasks/${ids['DIG-task']}/files`)).data.items).toEqual([])
    // und nichts aus dem anderen Bereich
    expect((await as(g).get(`/api/pages/${ids['PRE-page']}`)).status).toBe(404);
    // Suche: Notizen ja, andere Werkzeuge nein
    const found = json((await as(g).get(`/api/search?q=DIG-&project=${pid}`)).data);
    expect(found).toContain('DIG-Seite');
    for (const w of ['DIG-Thema', 'DIG-Journal', 'DIG-Termin', 'PRE-']) expect([w, found.includes(w)]).toEqual([w, false]);
    // Verlauf: keine Ereignisse verborgener Werkzeuge
    const act = (await as(g).get(`/api/projects/${pid}/activity`)).data;
    const types = new Set((act.items ?? []).map((x: { type: string }) => x.type));
    for (const t of types) expect(String(t)).not.toMatch(/^(talk|journal|event|file|folder)\./);
    // Schreiben in einem verborgenen Werkzeug geht auch nicht
    expect((await as(g).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'x', body: 'y', areaId: ids.digilog })).status).toBe(404);
    // Erklärung „Warum hat diese Person Zugriff?“ nennt die Werkzeuge
    const why = (await as(ana).get(`/api/projects/${pid}/members/${g.id}/access`)).data;
    expect(json(why)).toContain('Werkzeuge: Aufgaben, Notizen');
  });

  it('nur Aufgaben (leere Auswahl) wirkt wie „Material aus“; Ändern gilt sofort', async () => {
    const g = await invite('nur-aufgaben@extern.test', { wholeProject: false, areaIds: [ids.digilog], tools: [] });
    const snap = (await as(g).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual([]);
    expect(snap.project.guest).toMatchObject({ material: false, tools: [] });
    expect((await as(g).get(`/api/tasks/${ids['DIG-task']}`)).status).toBe(200);
    expect((await as(g).get(`/api/pages/${ids['DIG-page']}`)).status).toBe(404);
    // Leitung schaltet Notizen und Termine frei
    const dto = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests.find((x: { userId: string }) => x.userId === g.id);
    expect(dto.tools).toEqual([]);
    const up = await as(ana).patch(`/api/projects/${pid}/guests/${g.id}`, { opId: op(), expectedVersion: dto.version, patch: { tools: ['events', 'docs'] } });
    expect(up.status).toBe(200);
    expect(up.data.tools).toEqual(['docs', 'events']);
    expect((await as(g).get(`/api/pages/${ids['DIG-page']}`)).status).toBe(200);
    expect((await as(g).get(`/api/events/${ids['DIG-event']}`)).status).toBe(200);
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).data.project.tools).toEqual(['docs', 'events']);
    // alle wieder an: gespeichert als „alle“ (null)
    const all = await as(ana).patch(`/api/projects/${pid}/guests/${g.id}`, { opId: op(), expectedVersion: up.data.version, patch: { tools: ['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans'] } });
    expect(all.data.tools).toBeNull();
  });

  it('ohne Auswahl bleibt alles wie bisher (Bestand)', async () => {
    const g = await invite('bestand@extern.test', { wholeProject: false, areaIds: [ids.digilog] });
    const snap = (await as(g).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual(expect.arrayContaining(['docs', 'files', 'talk', 'journal', 'events']));
    expect(snap.project.guest.tools).toBeUndefined();
    expect((await as(g).get(`/api/topics/${ids['DIG-topic']}`)).status).toBe(200);
  });

  it('Vorschau „So sieht diese Person das Projekt“ mit geplanter Werkzeugauswahl', async () => {
    const scope = `~scope:comment:0:${ids.digilog}:w=docs`;
    const get = (path: string) => app.request(path, { headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-als': scope } });
    const snap = await (await get(`/api/projects/${pid}/snapshot`)).json();
    expect(snap.project.tools).toEqual(['docs']);
    expect((await get(`/api/pages/${ids['DIG-page']}`)).status).toBe(200);
    expect((await get(`/api/topics/${ids['DIG-topic']}`)).status).toBe(404);
  });

  it('Projektlink auf einen Bereich und ausgewählte Werkzeuge; Änderungen gelten für beigetretene Linkgäste', async () => {
    const bad = await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment', wholeProject: false, areaIds: [] });
    expect(bad.status).toBe(400);
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment', wholeProject: false, areaIds: [ids.digilog], tools: ['docs'] })).data;
    expect(l).toMatchObject({ wholeProject: false, areaIds: [ids.digilog], tools: ['docs'] });
    const token = l.url.split('/l/')[1];
    const pv = (await anon().get(`/api/pl/${token}`)).data;
    expect(pv.tools).toEqual(['tasks', 'docs']);
    const j = await anon().post(`/api/pl/${token}/join`, { name: 'Lia Link' });
    expect(j.status).toBe(201);
    const lg = { cookie: cookieFrom(j.res), id: '' };
    const snap = (await as(lg).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.areas.map((a: { name: string }) => a.name)).toEqual(['Digilog']);
    expect(snap.project.tools).toEqual(['docs']);
    expect((await as(lg).get(`/api/pages/${ids['DIG-page']}`)).status).toBe(200);
    expect((await as(lg).get(`/api/pages/${ids['PRE-page']}`)).status).toBe(404);
    expect((await as(lg).get(`/api/tasks/${ids['PRE-task']}`)).status).toBe(404);
    expect((await as(lg).get(`/api/topics/${ids['DIG-topic']}`)).status).toBe(404);
    // Leitung erweitert: ganzes Projekt, Gespräche dazu – gilt sofort
    const up = await as(ana).patch(`/api/projects/${pid}/project-links/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { wholeProject: true, tools: ['docs', 'talk'] } });
    expect(up.status).toBe(200);
    expect(up.data).toMatchObject({ wholeProject: true, areaIds: [], tools: ['docs', 'talk'] });
    expect((await as(lg).get(`/api/tasks/${ids['PRE-task']}`)).status).toBe(200);
    expect((await as(lg).get(`/api/topics/${ids['DIG-topic']}`)).status).toBe(200);
    expect((await as(lg).get(`/api/events/${ids['DIG-event']}`)).status).toBe(404);
    // und wieder enger: nur Presse
    const down = await as(ana).patch(`/api/projects/${pid}/project-links/${l.id}`, { opId: op(), expectedVersion: up.data.version, patch: { wholeProject: false, areaIds: [ids.presse] } });
    expect(down.status).toBe(200);
    expect((await as(lg).get(`/api/tasks/${ids['DIG-task']}`)).status).toBe(404);
    expect((await as(lg).get(`/api/tasks/${ids['PRE-task']}`)).status).toBe(200);
  });

  it('ADR 0236: Mitglied mit Zugangsprofil „Aufgaben und Notizen“ – auch Ziele & Risiken lassen sich abwählen', async () => {
    const mia = await inviteNewUser(app, admin, ws, 'mia@werft.test');
    expect((await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: mia.id })).status).toBe(201);
    const version = async () => ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === mia.id)!.version;
    expect((await as(mia).get(`/api/projects/${pid}/goals`)).status).toBe(200);
    const r = await as(ana).patch(`/api/projects/${pid}/members/${mia.id}`, { opId: op(), expectedVersion: await version(), patch: { profile: { access: 'edit', onlyAssigned: false, ownCreated: false, material: true, tools: ['docs'] } } });
    expect(r.status).toBe(200);
    const snap = (await as(mia).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual(['docs']);
    expect(snap.project.limits).toMatchObject({ tools: ['docs'], material: true });
    expect(snap.members.find((m: { userId: string }) => m.userId === mia.id).profile.tools).toEqual(['docs']);
    // Mitglied sieht alle Bereiche, aber nur Aufgaben und Notizen
    expect((await as(mia).get(`/api/pages/${ids['PRE-page']}`)).status).toBe(200);
    expect((await as(mia).get(`/api/tasks/${ids['PRE-task']}`)).status).toBe(200);
    for (const path of [`/api/projects/${pid}/goals`, `/api/projects/${pid}/topics`, `/api/topics/${ids['PRE-topic']}`, `/api/events/${ids['PRE-event']}`, `/api/projects/${pid}/journal`])
      expect([path, (await as(mia).get(path)).status]).toEqual([path, 404]);
    const found = json((await as(mia).get(`/api/search?q=PRE-&project=${pid}`)).data);
    expect(found).toContain('PRE-Seite');
    expect(found).not.toContain('PRE-Thema');
    expect(json((await as(ana).get(`/api/projects/${pid}/members/${mia.id}/access`)).data)).toContain('Ziele & Risiken');
    // Profil zurücksetzen: wieder alles
    await as(ana).patch(`/api/projects/${pid}/members/${mia.id}`, { opId: op(), expectedVersion: await version(), patch: { profile: null } });
    expect((await as(mia).get(`/api/topics/${ids['PRE-topic']}`)).status).toBe(200);
    expect((await as(mia).get(`/api/projects/${pid}/snapshot`)).data.project.limits).toBeUndefined();
  });

  it('ADR 0237: Datenwerkzeuge – Gäste nur ausdrücklich (nur lesen), Projektlinks nie Personen und Eingang', async () => {
    const ok = async (u: User, path: string) => (await as(u).get(path)).status === 200;
    // ohne Auswahl: wie bisher nichts davon
    const plain = await invite('plain@extern.test', { wholeProject: true });
    expect((await as(plain).get(`/api/projects/${pid}/snapshot`)).data.project.tools).not.toEqual(expect.arrayContaining(['budget']));
    for (const path of [`/api/projects/${pid}/budget`, `/api/projects/${pid}/people`, `/api/projects/${pid}/intake`]) expect([path, await ok(plain, path)]).toEqual([path, false]);
    // ausdrücklich Budget und Personen
    const kasse = await invite('kasse@extern.test', { wholeProject: true, tools: ['docs', 'budget', 'people'] });
    const snap = (await as(kasse).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual(expect.arrayContaining(['docs', 'budget', 'people']));
    expect(snap.project.tools).not.toContain('intake');
    expect(await ok(kasse, `/api/projects/${pid}/budget`)).toBe(true);
    expect(await ok(kasse, `/api/projects/${pid}/people`)).toBe(true);
    expect(await ok(kasse, `/api/projects/${pid}/intake`)).toBe(false);
    // nur lesen
    expect((await as(kasse).post(`/api/projects/${pid}/budget/lines`, { opId: op(), name: 'Catering', planCents: 1000 })).status).toBe(403);
    expect((await as(kasse).post(`/api/projects/${pid}/people`, { opId: op(), name: 'Neu' })).status).toBe(403);
    const dto = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests.find((x: { email: string }) => x.email === 'kasse@extern.test');
    expect(dto.tools).toEqual(['docs', 'budget', 'people']);
    // Projektlinks: Personen und Eingang nicht wählbar, Budget schon
    expect((await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view', tools: ['people'] })).status).toBe(400);
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view', tools: ['budget'] })).data;
    expect(l.tools).toEqual(['budget']);
    const j = await anon().post(`/api/pl/${l.url.split('/l/')[1]}/join`, { name: 'Lou Link' });
    const lg = { cookie: cookieFrom(j.res), id: (await client(app, cookieFrom(j.res)).get('/api/me')).data.user.id };
    expect(await ok(lg, `/api/projects/${pid}/budget`)).toBe(true);
    expect(await ok(lg, `/api/projects/${pid}/people`)).toBe(false);
    const lgDto = (await as(ana).get(`/api/projects/${pid}/members`)).data;
    const v = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === lg.id)!.version;
    expect(lgDto).toBeTruthy();
    expect((await as(ana).patch(`/api/projects/${pid}/guests/${lg.id}`, { opId: op(), expectedVersion: v, patch: { tools: ['people'] } })).status).toBe(422);
  });

  it('ADR 0237: Mitglied mit „Bearbeiten“ – Budget und Eingang im Zugangsprofil abwählbar', async () => {
    const max = await inviteNewUser(app, admin, ws, 'max@werft.test');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: max.id });
    expect((await as(max).get(`/api/projects/${pid}/budget`)).status).toBe(200);
    const v = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((m) => m.userId === max.id)!.version;
    const all = ['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'goals', 'time', 'people', 'resources'];
    expect((await as(ana).patch(`/api/projects/${pid}/members/${max.id}`, { opId: op(), expectedVersion: v, patch: { profile: { access: 'edit', onlyAssigned: false, ownCreated: false, material: true, tools: all } } })).status).toBe(200);
    const snap = (await as(max).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).not.toContain('budget');
    expect(snap.project.tools).not.toContain('intake');
    expect((await as(max).get(`/api/projects/${pid}/budget`)).status).toBe(404);
    expect((await as(max).get(`/api/projects/${pid}/intake`)).status).toBe(404);
    expect((await as(max).get(`/api/projects/${pid}/resources`)).status).toBe(200);
  });

  it('ein Projektlink ohne Angaben teilt wie bisher das ganze Projekt mit allen Werkzeugen', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view' })).data;
    expect(l).toMatchObject({ wholeProject: true, areaIds: [], tools: null });
    const j = await anon().post(`/api/pl/${l.url.split('/l/')[1]}/join`, { name: 'Lars Leser' });
    const lg = { cookie: cookieFrom(j.res), id: '' };
    expect((await as(lg).get(`/api/topics/${ids['PRE-topic']}`)).status).toBe(200);
  });
});

describe('Werkzeug-Zuordnung (ADR 0235)', () => {
  const pid = '0b7c1a8e-1d2f-4c3b-9a5e-6f7a8b9c0d1e';
  it('ordnet Wege den Werkzeugen zu – Aufgabenwege bleiben frei', () => {
    expect(toolOfPath(`/api/projects/${pid}/pages`)).toBe('docs');
    expect(toolOfPath(`/api/pages/${pid}/comments`)).toBe('docs');
    expect(toolOfPath(`/api/projects/${pid}/files/query`)).toBe('files');
    expect(toolOfPath(`/api/projects/${pid}/files/images`)).toBeUndefined();
    expect(toolOfPath(`/api/projects/${pid}/chat`)).toBe('talk');
    expect(toolOfPath(`/api/talk-posts/${pid}`)).toBe('talk');
    expect(toolOfPath(`/api/projects/${pid}/journal/export`)).toBe('journal');
    expect(toolOfPath(`/api/events/${pid}/tasks`)).toBe('events');
    expect(toolOfPath(`/api/projects/${pid}/register`)).toBe('approvals');
    expect(toolOfPath(`/api/projects/${pid}/overview`)).toBe('overview');
    for (const p of [`/api/projects/${pid}/tasks`, `/api/tasks/${pid}/files`, `/api/projects/${pid}/snapshot`, `/api/projects/${pid}/approvals`, `/api/projects/${pid}/eventsx`]) expect([p, toolOfPath(p)]).toEqual([p, undefined]);
  });
  it('Live: Ereignisse verborgener Werkzeuge erreichen den Gast nicht', () => {
    const a: Access = { full: true, general: true, areas: new Set(), sees: () => true, guest: 'edit', tools: new Set(['docs']) };
    expect(seesEvent(a, { scoped: true, areaId: null, taskId: null, type: 'page.changed' })).toBe(true);
    expect(seesEvent(a, { scoped: true, areaId: null, taskId: null, type: 'talk.post.changed' })).toBe(false);
    expect(seesEvent(a, { scoped: true, areaId: null, taskId: null, type: 'file.changed' })).toBe(false);
    expect(seesEvent(a, { scoped: true, areaId: null, taskId: null, type: 'event.changed' })).toBe(false);
    expect(seesEvent(a, { scoped: true, areaId: null, taskId: null, type: 'task.changed' })).toBe(true);
  });
});
