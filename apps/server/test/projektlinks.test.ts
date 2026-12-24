import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { db, schema } from '../src/platform/db/index.js';
import { eq } from 'drizzle-orm';
import { resetRateLimits } from '../src/platform/ratelimit.js';

type User = { cookie: string; id: string };

/**
 * Abnahme 0.58 N01 (ADR 0055): ganzes Projekt per Link – Linkgast-Konto, Stufen, Grenzen, Entzug, Alltag, Bestand.
 * Entspricht den Szenarien L1–L6 des Berichts (Serverseite; Oberfläche in E2E a33).
 */
dbDescribe('Abnahme 0.58 – Projekt per Link (N01, L1–L6)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let gina: User;
  let pid: string;
  let other: string;
  let listId: string;
  let teamTask: string;
  let teamPage: string;
  let shareToken: string;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const anon = () => client(app);
  const tokenOf = (url: string) => url.split('/l/')[1]!;
  const newLink = async (access: 'view' | 'comment' | 'edit', extra: object = {}) => (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access, label: `Link ${access}`, ...extra })).data;
  const join = async (token: string, name: string, password?: string) => {
    const r = await anon().post(`/api/pl/${token}/join`, { name, ...(password !== undefined ? { password } : {}) });
    return { status: r.status, data: r.data, cookie: r.status === 201 ? cookieFrom(r.res) : '' };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'files', 'docs', 'talk'] } });
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geheimprojekt' })).data.id;
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Bühne aufbauen', listId });
    // interner Team-Bereich mit Aufgabe und Seite
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const lt = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Intern', areaId: a.id })).data.id;
    teamTask = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Gagen kalkulieren', listId: lt })).data.id;
    teamPage = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Interne Kalkulation', areaId: a.id })).data.id;
    // Bestand: ein Kontogast und ein Einzelinhaltslink
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const acc = await anon().post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
    gina.id = (await as(gina).get('/api/me')).data.user.id;
    const t = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.find((x: { title: string }) => x.title === 'Bühne aufbauen');
    shareToken = (await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: t.id })).data.url.split('/s/')[1];
  });
  beforeEach(() => resetRateLimits());

  it('nur die Projektleitung verwaltet Projektlinks; Gäste und Fremde sehen nichts', async () => {
    expect((await as(gina).get(`/api/projects/${pid}/project-links`)).status).toBe(404);
    expect((await as(gina).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' })).status).toBe(403);
    const l = await newLink('view');
    expect(l).toMatchObject({ access: 'view', label: 'Link view', hasPassword: false, guests: [] });
    expect(l.url).toMatch(/\/l\/[A-Za-z0-9_-]{20,}$/);
    const items = (await as(ana).get(`/api/projects/${pid}/project-links`)).data.items;
    expect(items.find((x: { id: string }) => x.id === l.id).url).toBe(l.url);
  });

  it('L1 Lesen: ohne Konto öffnen, Name angeben, Projekt lesen – kein Schreibweg, keine fremden Projekte, kein Kontoverwalten', async () => {
    const l = await newLink('view');
    const pv = (await anon().get(`/api/pl/${tokenOf(l.url)}`)).data;
    expect(pv).toMatchObject({ project: 'Sommerfest', access: 'view', hasPassword: false, signedIn: null });
    expect(pv.tools).toEqual(expect.arrayContaining(['tasks', 'files', 'docs', 'talk']));
    expect((await join(tokenOf(l.url), '')).status).toBe(400);
    const j = await join(tokenOf(l.url), 'Lea Leserin');
    expect(j.status).toBe(201);
    expect(j.data).toMatchObject({ projectId: pid });
    const snap = await as(j.cookie).get(`/api/projects/${pid}/snapshot`);
    expect(snap.status).toBe(200);
    expect(snap.data.project.role).toBe('guest');
    const me = snap.data.members.find((m: { name: string }) => m.name === 'Lea Leserin');
    expect(me).toMatchObject({ viaLink: true, email: '' });
    expect((await as(j.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Darf nicht', listId })).status).toBe(403);
    expect((await as(j.cookie).get(`/api/projects/${other}/snapshot`)).status).toBe(404);
    expect((await as(j.cookie).get(`/api/workspaces/${ws}/members`)).status).toBe(404);
    expect((await as(j.cookie).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' })).status).toBe(403);
    expect((await as(j.cookie).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'x@y.test', access: 'edit', wholeProject: true, areaIds: [] })).status).toBeGreaterThanOrEqual(403);
    // kein Umwandeln in ein vollwertiges Konto
    expect((await as(j.cookie).post('/api/auth/change-email', { newEmail: 'lea@example.test' })).status).toBe(403);
    expect((await as(j.cookie).post('/api/auth/update-user', { name: 'Admin' })).status).toBe(403);
    // erneutes Öffnen mit derselben Sitzung: einfach weiter, kein zweites Konto
    const again = await as(j.cookie).post(`/api/pl/${tokenOf(l.url)}/join`, { name: 'egal' });
    expect(again.status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/project-links`)).data.items.find((x: { id: string }) => x.id === l.id).guests).toHaveLength(1);
  });

  it('L2 Bearbeiten: zwei Linkgäste ändern dieselbe Aufgabe – unterscheidbar, Konflikt sichtbar (409)', async () => {
    const l = await newLink('edit');
    const a = await join(tokenOf(l.url), 'Ali Helfer');
    const b = await join(tokenOf(l.url), 'Bea Helferin');
    const t = (await as(a.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Getränke besorgen', listId })).data;
    expect(t.createdBy).not.toBe(undefined);
    const r1 = await as(b.cookie).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Getränke und Eis besorgen' } });
    expect(r1.status).toBe(200);
    const r2 = await as(a.cookie).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Nur Getränke' } });
    expect(r2.status).toBe(409);
    expect((await as(a.cookie).post(`/api/tasks/${t.id}/comments`, { opId: op(), id: randomUUID(), body: 'Mache ich' })).status).toBe(201);
    const members = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; name: string; viaLink?: boolean }[];
    const ids = members.filter((m) => m.viaLink).map((m) => m.name);
    expect(ids).toEqual(expect.arrayContaining(['Ali Helfer', 'Bea Helferin']));
    // Löschen bleibt ausgeschlossen
    expect((await as(a.cookie).del(`/api/tasks/${t.id}`, { opId: op() })).status).toBe(403);
    // Notiz anlegen (Inhalt selbst läuft über den Live-Raum)
    expect((await as(a.cookie).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Einkaufsliste' })).status).toBe(201);
  });

  it('L3 Grenzen: Team-Bereich, fremde IDs, Suche, Zähler und Verlauf verraten nichts', async () => {
    const l = await newLink('edit');
    const g = await join(tokenOf(l.url), 'Neugierig');
    expect((await as(g.cookie).get(`/api/tasks/${teamTask}`)).status).toBe(404);
    expect((await as(g.cookie).get(`/api/pages/${teamPage}`)).status).toBe(404);
    expect((await as(g.cookie).patch(`/api/tasks/${teamTask}`, { opId: op(), expectedVersion: 1, patch: { title: 'x' } })).status).toBe(404);
    const s = (await as(g.cookie).get(`/api/search?q=kalk&project=${pid}`)).data;
    expect(JSON.stringify(s)).not.toMatch(/Gagen|Interne Kalkulation/);
    const tasks = (await as(g.cookie).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[];
    expect(tasks.map((x) => x.title)).not.toContain('Gagen kalkulieren');
    const o = (await as(g.cookie).get(`/api/projects/${pid}/overview?today=2026-10-29`)).data;
    expect(JSON.stringify(o)).not.toContain('Gagen');
    const act = (await as(g.cookie).get(`/api/projects/${pid}/activity`)).data;
    expect(JSON.stringify(act)).not.toMatch(/Gagen|Interne Kalkulation/);
  });

  it('L4 Entzug: Rechteabsenkung, Ablauf, Notfallsperre und Widerruf wirken auf offene Sitzungen', async () => {
    const l = await newLink('edit');
    const g = await join(tokenOf(l.url), 'Paul');
    expect((await as(g.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Darf', listId })).status).toBe(201);
    // Absenken auf „Ansehen“
    const lowered = (await as(ana).patch(`/api/projects/${pid}/project-links/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { access: 'view' } })).data;
    expect(lowered.access).toBe('view');
    expect((await as(g.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Darf nicht mehr', listId })).status).toBe(403);
    expect((await as(g.cookie).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    // Notfallsperre: Zugang ruht, neues Beitreten geht nicht; Entsperren bringt ihn zurück
    expect((await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test' })).status).toBe(200);
    expect((await as(g.cookie).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await join(tokenOf(l.url), 'Neu während Sperre')).status).toBe(404);
    expect((await as(ana).del(`/api/projects/${pid}/external-lock`, { opId: op() })).status).toBe(200);
    expect((await as(g.cookie).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    // Ablauf: Link und Linkgäste enden mit dem Tag (hier: auf gestern gesetzt)
    await db.update(schema.projectLink).set({ expiresOn: '2020-01-01' }).where(eq(schema.projectLink.id, l.id));
    await db.update(schema.projectMember).set({ guestUntil: '2020-01-01' }).where(eq(schema.projectMember.userId, (await as(g.cookie).get('/api/me')).data.user.id));
    expect((await as(g.cookie).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await anon().get(`/api/pl/${tokenOf(l.url)}`)).status).toBe(404);
    await db.update(schema.projectLink).set({ expiresOn: null }).where(eq(schema.projectLink.id, l.id));
    await db.update(schema.projectMember).set({ guestUntil: null }).where(eq(schema.projectMember.userId, (await as(g.cookie).get('/api/me')).data.user.id));
    // Widerruf: Sitzung endet, erneute Abrufe/Schreibversuche scheitern, Link öffnet nicht mehr
    const cur = (await as(ana).get(`/api/projects/${pid}/project-links`)).data.items.find((x: { id: string }) => x.id === l.id);
    expect((await as(ana).del(`/api/projects/${pid}/project-links/${l.id}`, { opId: op() })).status).toBe(200);
    expect((await as(g.cookie).get('/api/me')).status).toBe(401);
    expect((await as(g.cookie).get(`/api/projects/${pid}/snapshot`)).status).toBe(401);
    expect((await as(g.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'nach Widerruf', listId })).status).toBe(401);
    expect((await anon().get(`/api/pl/${tokenOf(cur.url)}`)).status).toBe(404);
    expect((await join(tokenOf(cur.url), 'Zu spät')).status).toBe(404);
    const after = (await as(ana).get(`/api/projects/${pid}/project-links`)).data.items.find((x: { id: string }) => x.id === l.id);
    expect(after).toMatchObject({ url: null, guests: [] });
    expect(after.revokedAt).toBeTruthy();
    // in „Externe Zugriffe“ als widerrufen sichtbar
    const ext = (await as(ana).get('/api/external-access')).data.items as { id: string; state: string; type: string }[];
    expect(ext.find((x) => x.id === `projectlink:${l.id}`)).toMatchObject({ type: 'projectlink', state: 'revoked' });
  });

  it('L5 Alltag: Passwort, falscher Link, neue Inhalte erscheinen, Datei → Rückmeldung → Aufgabe', async () => {
    const l = await newLink('comment', { password: 'sommer26' });
    expect((await anon().get(`/api/pl/${tokenOf(l.url)}`)).data.hasPassword).toBe(true);
    expect((await join(tokenOf(l.url), 'Kim')).status).toBe(401);
    expect((await join(tokenOf(l.url), 'Kim', 'falsch')).status).toBe(403);
    const k = await join(tokenOf(l.url), 'Kim', 'sommer26');
    expect(k.status).toBe(201);
    expect((await anon().get('/api/pl/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    // neue Inhalte im freigegebenen Projekt sind sofort erreichbar
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Ablaufplan' })).data;
    expect((await as(k.cookie).get(`/api/pages/${page.id}`)).status).toBe(200);
    // Kommentieren: Rückmeldung an einer Datei, Ändern nicht
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': 'Plakat.txt' }, body: new Uint8Array(Buffer.from('eins')) });
    const fid = (await up.json()).file.id;
    const c = await as(k.cookie).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Datum fehlt' });
    expect(c.status).toBe(201);
    expect((await as(k.cookie).patch(`/api/files/${fid}`, { opId: op(), expectedVersion: 1, patch: { name: 'x.txt' } })).status).toBe(403);
    const t = (await as(ana).post(`/api/files/${fid}/comments/${c.data.id}/task`, { opId: op(), title: 'Datum ergänzen' })).data;
    expect((await as(k.cookie).get(`/api/tasks/${t.task.id}`)).status).toBe(200);
  });

  it('L6 Bestand: Kontogast und Einzelinhaltslink unverändert; Linkgäste nicht in der Gästeliste; keine Abnahme durch Linkgäste; keine Mail', async () => {
    expect((await as(gina).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect((await as(gina).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'nein', listId })).status).toBe(403);
    expect((await anon().get(`/api/s/${shareToken}`)).status).toBe(200);
    const gs = (await as(ana).get(`/api/projects/${pid}/guests`)).data;
    expect(gs.guests.map((x: { name: string }) => x.name)).toEqual(['Gina Kundin']);
    const l = await newLink('edit');
    const g = await join(tokenOf(l.url), 'Fiona');
    const gid = (await as(g.cookie).get('/api/me')).data.user.id;
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Freigabe Plakat', listId })).data;
    const ap = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, approverId: gid });
    expect(ap.status).toBe(422);
    // Zuweisen benachrichtigt – aber nie per Mail an die Platzhalter-Adresse
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), expectedVersion: t.version, add: [gid], remove: [] });
    const { sentMails } = await import('../src/platform/mail.js');
    expect(sentMails.some((m) => m.to.endsWith('@link.werft.invalid'))).toBe(false);
    // alte Projekte werden nicht automatisch geteilt
    expect((await as(ana).get(`/api/projects/${other}/project-links`)).data.items).toEqual([]);
  });
});

/**
 * Abnahme 0.63 (Nachprüfung, Priorität hoch): „Teilen per Link → Aus – alle Links ruhen“ muss auch BESTEHENDE
 * Linkgast-Zugänge pausieren – Lesen, Kommentieren, Bearbeiten, Dateien; Mitglieder und Kontogäste unberührt;
 * Wiedereinschalten nur für weiterhin gültige Links; Notfallsperre und Ausschalten überlagern sich richtig.
 */
dbDescribe('Abnahme 0.63 – „Teilen per Link aus“ pausiert bestehende Linkgäste', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let gina: User;
  let pid: string;
  let listId: string;
  let fid: string;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const anon = () => client(app);
  const tokenOf = (url: string) => url.split('/l/')[1]!;
  const join = async (url: string, name: string) => cookieFrom((await anon().post(`/api/pl/${tokenOf(url)}/join`, { name })).res);
  const sharing = async (mode: 'off' | 'leads' | 'members') => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { sharing: mode } });
    expect(r.status).toBe(200);
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const cur = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: cur.version, patch: { tools: ['files', 'docs'] } });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const acc = await anon().post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': 'Plan.txt' }, body: new Uint8Array(Buffer.from('Plan')) });
    fid = (await up.json()).file.id;
  });
  beforeEach(() => resetRateLimits());

  it('Ausschalten pausiert bestehende Linkgäste (Lesen, Kommentieren, Bearbeiten, Dateien); Mitglieder und Kontogäste unberührt', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit', label: 'Helfer' })).data;
    const g = await join(l.url, 'Hanna Helferin');
    const t = (await as(g).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Getränke', listId })).data;
    expect(t.id).toBeTruthy();
    expect((await as(g).get('/api/me')).data.linkAccess).toMatchObject({ projectId: pid, project: 'Sommerfest', state: 'active' });
    await sharing('off');
    // das beschriebene Szenario: Link 404 – und ebenso Projektabruf und Anlegen
    expect((await anon().get(`/api/pl/${tokenOf(l.url)}`)).status).toBe(404);
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(g).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'nach dem Ausschalten', listId })).status).toBe(404);
    expect((await as(g).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'x' } })).status).toBe(404);
    expect((await as(g).post(`/api/tasks/${t.id}/comments`, { opId: op(), id: randomUUID(), body: 'Hallo' })).status).toBe(404);
    expect((await as(g).get(`/api/tasks/${t.id}`)).status).toBe(404);
    expect((await as(g).get(`/api/files/${fid}`)).status).toBe(404);
    expect((await as(g).get(`/api/files/${fid}/download`)).status).toBe(404);
    expect((await as(g).post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Rückmeldung' })).status).toBe(404);
    // verständlicher Zustand für offene Ansichten
    expect((await as(g).get('/api/me')).data.linkAccess).toMatchObject({ state: 'paused', project: 'Sommerfest' });
    // Mitglieder und eingeladene Kontogäste arbeiten normal weiter
    expect((await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Mitglied darf', listId })).status).toBe(201);
    expect((await as(gina).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect((await as(gina).post(`/api/tasks/${t.id}/comments`, { opId: op(), id: randomUUID(), body: 'Kontogast darf' })).status).toBe(201);
    // Projektleitung sieht den Zustand
    const ext = (await as(ana).get('/api/external-access')).data.items as { who: string; state: string; limits: string[] }[];
    expect(ext.find((x) => x.who === 'Hanna Helferin')).toMatchObject({ state: 'locked' });
    expect(ext.find((x) => x.who === 'Hanna Helferin')!.limits).toContain('ruht: Teilen per Link aus');
    // Wiedereinschalten: gültiger Link → Zugang zurück, mit unveränderter Stufe
    await sharing('leads');
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect((await as(g).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'wieder da', listId })).status).toBe(201);
    expect((await as(g).get('/api/me')).data.linkAccess.state).toBe('active');
    expect((await anon().get(`/api/pl/${tokenOf(l.url)}`)).status).toBe(200);
  });

  it('Wiedereinschalten: widerrufene und abgelaufene Links bleiben gesperrt', async () => {
    const valid = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment', label: 'gültig' })).data;
    const revoked = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment', label: 'widerrufen' })).data;
    const expired = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment', label: 'abgelaufen' })).data;
    const gv = await join(valid.url, 'Valerie');
    const gr = await join(revoked.url, 'Rolf');
    const ge = await join(expired.url, 'Erik');
    await sharing('off');
    for (const c of [gv, gr, ge]) expect((await as(c).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    // während „aus“: ein Link wird widerrufen, einer läuft ab
    expect((await as(ana).del(`/api/projects/${pid}/project-links/${revoked.id}`, { opId: op() })).status).toBe(200);
    await db.update(schema.projectLink).set({ expiresOn: '2020-01-01' }).where(eq(schema.projectLink.id, expired.id));
    await sharing('members');
    expect((await as(gv).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect((await as(gr).get(`/api/projects/${pid}/snapshot`)).status).toBe(401); // Sitzung mit dem Widerruf beendet
    expect((await as(ge).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(ge).get('/api/me')).data.linkAccess.state).toBe('expired');
    expect((await anon().get(`/api/pl/${tokenOf(expired.url)}`)).status).toBe(404);
  });

  it('Notfallsperre und „aus“ überlagern sich: Entsperren holt Linkgäste nicht zurück, solange Teilen aus ist', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit', label: 'Sperre' })).data;
    const g = await join(l.url, 'Sven');
    expect((await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test' })).status).toBe(200);
    await sharing('off');
    expect((await as(ana).del(`/api/projects/${pid}/external-lock`, { opId: op() })).status).toBe(200);
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(g).get('/api/me')).data.linkAccess.state).toBe('paused');
    expect((await as(gina).get(`/api/projects/${pid}/snapshot`)).status).toBe(200); // Kontogast nach dem Entsperren zurück
    // umgekehrt: aus → Sperre → wieder ein → weiterhin gesperrt → entsperren → zurück
    expect((await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test 2' })).status).toBe(200);
    await sharing('leads');
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(g).get('/api/me')).data.linkAccess.state).toBe('locked');
    expect((await as(ana).del(`/api/projects/${pid}/external-lock`, { opId: op() })).status).toBe(200);
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
  });

  it('Änderungen an Stufe/Ablauf eines Links holen ruhende Linkgäste nicht zurück, solange Teilen aus ist', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view', label: 'Stufe' })).data;
    const g = await join(l.url, 'Stefan');
    await sharing('off');
    const cur = (await as(ana).get(`/api/projects/${pid}/project-links`)).data.items.find((x: { id: string }) => x.id === l.id);
    expect((await as(ana).patch(`/api/projects/${pid}/project-links/${l.id}`, { opId: op(), expectedVersion: cur.version, patch: { access: 'edit', expiresOn: null } })).status).toBe(200);
    expect((await as(g).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    await sharing('leads');
    expect((await as(g).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'mit neuer Stufe', listId })).status).toBe(201);
  });
});

/**
 * Nachprüfung 0.64 (Entwicklerbericht 29.10.2026): B01 Beitritt und Ausschalten laufen parallel – beide Reihenfolgen;
 * B02 Altzustand aus 0.63.0 (Teilen aus, Linkgast aktiv, kein Halt) wird bereinigt – beim Start und beim erneuten
 * Speichern von „Aus“, wiederholbar und nur für Linkgäste.
 */
dbDescribe('Nachprüfung 0.64 – Linksperre: Parallelität und Altbestand (B01, B02)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let gina: User;
  let pid: string;
  let listId: string;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const anon = () => client(app);
  const tokenOf = (url: string) => url.split('/l/')[1]!;
  const sharing = async (mode: 'off' | 'leads') => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    return as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { sharing: mode } });
  };
  /** Sperrt den Ablauf an einer Stelle, bis `release()` gerufen wird; `reached` meldet das Erreichen */
  const gate = () => {
    let release!: () => void;
    let reachedResolve!: () => void;
    const reached = new Promise<void>((r) => (reachedResolve = r));
    const held = new Promise<void>((r) => (release = r));
    return { hook: async () => (reachedResolve(), held), reached, release: () => release() };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    pid = p.id;
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    const acc = await anon().post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
  });
  beforeEach(() => resetRateLimits());

  it('B01 erst Beitritt (angehalten nach den Sperren), dann Ausschalten: der neue Linkgast ruht danach', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' })).data;
    const { joinHooks } = await import('../src/modules/projectlinks/service.js');
    const g1 = gate();
    joinHooks.afterLock = g1.hook;
    const joining = anon().post(`/api/pl/${tokenOf(l.url)}/join`, { name: 'Parallel 1' });
    await g1.reached;
    const switching = sharing('off'); // wartet auf die Projektsperre des Beitritts
    await new Promise((r) => setTimeout(r, 150));
    g1.release();
    const j = await joining;
    joinHooks.afterLock = undefined;
    expect(j.status).toBe(201);
    expect((await switching).status).toBe(200);
    const c = cookieFrom(j.res);
    expect((await as(c).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(c).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'darf nicht', listId })).status).toBe(404);
    expect((await as(c).get('/api/me')).data.linkAccess.state).toBe('paused');
    expect((await sharing('leads')).status).toBe(200);
  });

  it('B01 erst Ausschalten, dann Beitritt (angehalten vor den Sperren): der Beitritt scheitert', async () => {
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' })).data;
    const { joinHooks } = await import('../src/modules/projectlinks/service.js');
    const g2 = gate();
    joinHooks.beforeLock = g2.hook;
    const joining = anon().post(`/api/pl/${tokenOf(l.url)}/join`, { name: 'Parallel 2' });
    await g2.reached;
    expect((await sharing('off')).status).toBe(200);
    g2.release();
    const j = await joining;
    joinHooks.beforeLock = undefined;
    expect(j.status).toBe(404);
    // kein aktiver Linkgast im ausgeschalteten Projekt
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const active = await db
      .select({ userId: schema.linkGuest.userId })
      .from(schema.linkGuest)
      .innerJoin(schema.projectMember, and(eq(schema.projectMember.projectId, schema.linkGuest.projectId), eq(schema.projectMember.userId, schema.linkGuest.userId)))
      .where(eq(schema.linkGuest.projectId, pid));
    expect(active).toHaveLength(0);
    expect((await sharing('leads')).status).toBe(200);
  });

  it('B02 Altzustand: Bereinigung beim Start (wiederholbar) und beim erneuten Speichern von „Aus“ – nur Linkgäste', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq, sql } = await import('drizzle-orm');
    const { repairPausedLinkGuests } = await import('../src/modules/projectlinks/service.js');
    const l = (await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' })).data;
    const legacy = async (name: string) => cookieFrom((await anon().post(`/api/pl/${tokenOf(l.url)}/join`, { name })).res);
    const setOffRaw = () => db.update(schema.project).set({ settings: sql`jsonb_set(coalesce(${schema.project.settings}, '{}'::jsonb), '{sharing}', '"off"')` }).where(eq(schema.project.id, pid));
    const setOnRaw = () => db.update(schema.project).set({ settings: sql`jsonb_set(${schema.project.settings}, '{sharing}', '"leads"')` }).where(eq(schema.project.id, pid));
    // Altzustand nachbilden: aus, aber aktive Mitgliedschaft ohne Halt
    const a1 = await legacy('Altbestand 1');
    await setOffRaw();
    expect((await as(a1).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect(await repairPausedLinkGuests()).toBeGreaterThanOrEqual(1); // dazu der wieder aktive Linkgast aus B01
    expect((await as(a1).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(a1).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'nein', listId })).status).toBe(404);
    expect(await repairPausedLinkGuests()).toBe(0); // zweiter Lauf unschädlich
    expect((await as(gina).get(`/api/projects/${pid}/snapshot`)).status).toBe(200); // Kontogast unberührt
    // Variante: erneutes Speichern von „Aus“ bereinigt ebenfalls
    await setOnRaw();
    const a2 = await legacy('Altbestand 2');
    await setOffRaw();
    expect((await as(a2).get(`/api/projects/${pid}/snapshot`)).status).toBe(200);
    expect((await sharing('off')).status).toBe(200);
    expect((await as(a2).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    // Verlauf hält die Bereinigung fest
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('project-links-paused');
  });
});
