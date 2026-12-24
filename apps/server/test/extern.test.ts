import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Projektinsel W09/W10: Gastzugang mit Ablaufdatum (serverseitig), Übersicht „Externe Zugriffe“ je Rolle, einzelner
 * Widerruf, Notfallsperre (Gast, Link, Einladung, Kalender-Abo; Sofortstopp beim Zugriffsentscheid), Entsperren stellt
 * nur Ruhendes wieder her – ausdrücklich Widerrufenes nicht.
 */
dbDescribe('Externe Zugriffe, Ablauf und Notfallsperre (W09/W10)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User; // Projektleitung
  let ben: User; // Mitglied
  let gina: User; // Gast (ganzes Projekt, kommentieren)
  let pid: string;
  let other: string; // Projekt ohne Ana
  let page: string;
  let linkToken: string;
  let feedUrl: string;
  const as = (u: User) => client(app, u.cookie);
  const status = async (u: User, path: string) => (await app.request(path, { headers: { cookie: u.cookie } })).status;
  const project = async () => (await as(ana).get(`/api/projects/${pid}`)).data;

  async function acceptAsNew(acceptUrl: string, name: string): Promise<User> {
    const token = acceptUrl.split('/').pop()!;
    const acc = await client(app).post(`/api/invitations/${token}/accept`, { name, password: 'geheim-1234' });
    if (acc.status !== 201) throw new Error(`Annehmen fehlgeschlagen: ${acc.status}`);
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  }

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kunde Nord' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Intern' })).data.id;
    page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Angebot' })).data.id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    gina = await acceptAsNew(g.acceptUrl, 'Gina Gast');
    linkToken = (await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'page', targetId: page })).data.url.split('/').pop();
    feedUrl = (await as(gina).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data.url;
  });

  it('Ablaufdatum: nicht in der Vergangenheit; gilt sofort beim Zugriffsentscheid', async () => {
    const g = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests[0];
    expect(g.until).toBeNull();
    expect((await as(ana).patch(`/api/projects/${pid}/guests/${gina.id}`, { opId: op(), expectedVersion: g.version, patch: { until: '2020-01-01' } })).status).toBe(422);
    expect(await status(gina, `/api/projects/${pid}`)).toBe(200);
  });

  it('Übersicht: Projektleitung sieht ihre Projekte, Instanz-Admin alles, Mitglied ohne Leitung nichts', async () => {
    const mine = (await as(ana).get('/api/external-access')).data;
    expect(mine.projects.map((p: { name: string }) => p.name)).toEqual(['Kunde Nord']);
    const types = mine.items.map((i: { type: string; state: string }) => `${i.type}:${i.state}`).sort();
    expect(types).toEqual(['feed:active', 'guest:active', 'link:active']);
    const link = mine.items.find((i: { type: string }) => i.type === 'link');
    expect(link.scope).toBe('Seite „Angebot“');
    expect(JSON.stringify(mine)).not.toContain(linkToken);
    // Instanz-Admin ist kein Mitglied: alle Projekte, aber keine Inhaltstitel
    const all = (await client(app, admin).get('/api/external-access')).data;
    expect(all.projects.map((p: { name: string }) => p.name).sort()).toEqual(['Intern', 'Kunde Nord']);
    expect(all.items.find((i: { type: string }) => i.type === 'link').scope).toContain('nur für Projektmitglieder');
    // Ben leitet nur „Intern“ (ohne Externe)
    const bens = (await as(ben).get('/api/external-access')).data;
    expect(bens.projects.map((p: { name: string }) => p.name)).toEqual(['Intern']);
    expect(bens.items).toHaveLength(0);
    // Gast sieht nichts
    expect((await as(gina).get('/api/external-access')).data.items).toHaveLength(0);
    expect((await as(ben).get(`/api/projects/${pid}/external-lock`)).status).toBe(404);
  });

  it('Notfallsperre: Vorschau zählt, Grund nötig, wirkt sofort auf Gast, Link, Kalender-Abo und Einladung', async () => {
    // offene Einladung vor der Sperre
    const inv = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'otto@extern.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    const preview = (await as(ana).get(`/api/projects/${pid}/external-lock`)).data;
    expect(preview).toEqual({ guests: 1, invitations: 1, links: 1, feeds: 1, locked: false });
    expect((await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: '' })).status).toBe(400);
    const r = await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Verdacht auf Weitergabe' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ guests: 1, links: 1, locked: true, complete: true, failed: [] });
    // Gast: kein Zugriff, auch nicht über Direktadresse, Lobby zeigt das Projekt nicht
    expect(await status(gina, `/api/projects/${pid}`)).toBe(404);
    expect(await status(gina, `/api/pages/${page}`)).toBe(404);
    const lobby = (await as(gina).get(`/api/workspaces/${ws}/projects`)).data;
    expect(JSON.stringify(lobby)).not.toContain('Kunde Nord');
    // Link und Kalender-Abo
    expect((await app.request(`/api/s/${linkToken}`)).status).toBe(404);
    expect((await app.request(new URL(feedUrl).pathname)).status).toBe(404);
    // Einladung annehmen: Zugang ruht, kein Zugriff
    const otto = await acceptAsNew(inv.acceptUrl, 'Otto Extern');
    expect(await status(otto, `/api/projects/${pid}`)).toBe(404);
    // Verwaltung zeigt den tatsächlichen Zustand
    const list = (await as(ana).get('/api/external-access')).data.items.filter((i: { project: { id: string } }) => i.project?.id === pid);
    expect(list.filter((i: { state: string }) => i.state === 'locked').map((i: { type: string; who: string }) => `${i.type}:${i.who}`).sort()).toEqual(['guest:Gina Gast', 'guest:Otto Extern', 'link:Person mit diesem Link']);
    expect((await project()).externalLock).toMatchObject({ reason: 'Verdacht auf Weitergabe' });
    // Verlauf: Akteur, Grund, Ergebnis
    const act = (await as(ana).get(`/api/projects/${pid}/activity`)).data.items as { meta: { action?: string; excerpt?: string } }[];
    expect(act.some((a) => a.meta.action === 'external-locked' && a.meta.excerpt === 'Verdacht auf Weitergabe')).toBe(true);
  });

  it('Während der Sperre widerrufen bleibt beendet; Entsperren stellt nur Ruhendes wieder her', async () => {
    // Otto ausdrücklich beenden
    const items = (await as(ana).get('/api/external-access')).data.items;
    const ottoItem = items.find((i: { who: string }) => i.who === 'Otto Extern');
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: ottoItem.id })).status).toBe(200);
    const linkItem = items.find((i: { type: string }) => i.type === 'link');
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: linkItem.id })).status).toBe(200);
    const r = await as(ana).del(`/api/projects/${pid}/external-lock`, { opId: op() });
    expect(r.status).toBe(200);
    expect(r.data.locked).toBe(false);
    expect(await status(gina, `/api/projects/${pid}`)).toBe(200);
    expect((await app.request(new URL(feedUrl).pathname)).status).toBe(200); // Abo wiederhergestellt
    const g = (await as(ana).get(`/api/projects/${pid}/guests`)).data;
    expect(g.guests.map((x: { name: string; access: string }) => `${x.name}:${x.access}`)).toEqual(['Gina Gast:comment']);
    expect((await app.request(`/api/s/${linkToken}`)).status).toBe(404); // widerrufener Link bleibt aus
    const after = (await as(ana).get('/api/external-access')).data.items;
    expect(after.find((i: { who: string }) => i.who === 'Otto Extern').state).toBe('ended');
  });

  it('Ablauf: abgelaufener Zugang ruht (Aufräum-Lauf), Verlängern stellt ihn wieder her', async () => {
    const { expireGuests } = await import('../src/modules/projects/guests.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    // Ende auf gestern setzen (direkt – über die Schnittstelle ist Vergangenheit nicht erlaubt)
    await db.update(schema.projectMember).set({ guestUntil: '2020-01-01' }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, gina.id)));
    expect(await status(gina, `/api/projects/${pid}`)).toBe(404); // sofort beim Zugriffsentscheid
    expect(await expireGuests()).toBe(1);
    const list = (await as(ana).get(`/api/projects/${pid}/guests`)).data;
    expect(list.guests).toHaveLength(0);
    expect(list.held.map((h: { name: string; reason: string }) => `${h.name}:${h.reason}`)).toEqual(['Gina Gast:expired']);
    expect((await as(ana).get('/api/external-access')).data.items.find((i: { who: string }) => i.who === 'Gina Gast').state).toBe('expired');
    expect((await as(ana).post(`/api/projects/${pid}/guests/${gina.id}/restore`, { opId: op(), until: '2020-02-02' })).status).toBe(422);
    const r = await as(ana).post(`/api/projects/${pid}/guests/${gina.id}/restore`, { opId: op(), until: '2099-12-31' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ access: 'comment', wholeProject: true, until: '2099-12-31' });
    expect(await status(gina, `/api/projects/${pid}`)).toBe(200);
  });

  it('Fremde Projekte bleiben verborgen; Widerruf fremder Einträge geht nicht', async () => {
    const all = (await client(app, admin).get('/api/external-access')).data.items;
    const g = all.find((i: { who: string }) => i.who === 'Gina Gast');
    expect((await as(ben).post('/api/external-access/revoke', { opId: op(), id: g.id })).status).toBe(404);
    expect((await as(ana).post(`/api/projects/${other}/external-lock`, { opId: op(), reason: 'Test der Grenze' })).status).toBe(404);
  });
});
