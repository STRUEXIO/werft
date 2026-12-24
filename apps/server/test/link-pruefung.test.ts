import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

describe('fetchPublic: Abruf-Regel (ADR 0318)', () => {
  it('ruft nur öffentliche http(s)-Adressen auf üblichen Ports ohne Zugangsdaten', async () => {
    delete process.env.WERFT_LINK_ALLOW_PRIVATE;
    const { checkTarget, FetchRefused } = await import('../src/platform/fetchPublic.js');
    for (const bad of ['http://127.0.0.1/', 'http://localhost/', 'http://intranet.local/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest', 'ftp://example.org/', 'https://a:b@example.org/', 'https://example.org:22/', 'kein link'])
      expect(() => checkTarget(bad), bad).toThrow(FetchRefused);
    for (const good of ['https://example.org/', 'http://example.org:8080/x', 'https://93.184.216.34/']) expect(checkTarget(good).toString()).toContain(new URL(good).host);
  });
  it('liest den Titel: og:title vor <title>, Entitäten, Leerraum', async () => {
    const { titleOfHtml } = await import('../src/platform/fetchPublic.js');
    expect(titleOfHtml('<html><head><title>  Förder&amp;portal\n  Land </title></head></html>')).toBe('Förder&portal Land');
    expect(titleOfHtml('<meta content="Antrag &#8211; Schritt 1" property="og:title"><title>x</title>')).toBe('Antrag – Schritt 1');
    expect(titleOfHtml('<p>ohne</p>')).toBeNull();
  });
});

/** ADR 0318: Linktitel holen und Links prüfen – nur mit Einstellung der Instanz, standardmäßig aus */
dbDescribe('Linkprüfung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, user: { cookie: string; id: string }, guest: { cookie: string; id: string }, pid: string, base: string;
  let server: Server;
  const c = () => client(app, user.cookie);
  const create = async (title: string, url: string) => (await c().post(`/api/projects/${pid}/files/link`, { opId: op(), title, url, folderId: null })).data.file as { id: string; linkCheck?: unknown };

  beforeAll(async () => {
    process.env.WERFT_LINK_ALLOW_PRIVATE = '1';
    server = createServer((req, res) => {
      if (req.url === '/seite') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<html><head><title>Förderportal Land</title></head></html>');
      if (req.url === '/weiter') return res.writeHead(301, { location: '/seite' }).end();
      if (req.url === '/ohne-head') return req.method === 'HEAD' ? res.writeHead(405).end() : res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      if (req.url === '/intern') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Login</title>');
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    user = await inviteNewUser(app, s.cookie, s.workspaceId, 'links@werft.test');
    guest = await inviteNewUser(app, s.cookie, s.workspaceId, 'gast@werft.test');
    pid = (await c().post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Linksammlung' })).data.id;
    const p = (await c().get(`/api/projects/${pid}`)).data;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    await c().post(`/api/projects/${pid}/members`, { opId: op(), userId: guest.id });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'edit', guestWhole: true }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, guest.id)));
  });
  afterAll(async () => {
    delete process.env.WERFT_LINK_ALLOW_PRIVATE;
    await new Promise((r) => server.close(r));
  });

  it('aus: kein Titel, keine Prüfung, kein Hinweis im Konto; nur Instanz-Admins schalten', async () => {
    expect((await c().get('/api/me')).data.linkLookup).toBeUndefined();
    expect((await c().post(`/api/projects/${pid}/files/link-title`, { url: `${base}/seite` })).data).toEqual({ title: null });
    const f = await create('Seite', `${base}/seite`);
    expect((await c().post(`/api/files/${f.id}/link-check`, {})).status).toBe(403);
    const { checkLinks } = await import('../src/modules/files/linkLookup.js');
    expect(await checkLinks(new Date(), 60, 0)).toBe(0);
    expect((await c().put('/api/admin/link-lookup', { opId: op(), enabled: true })).status).toBe(403);
    expect((await client(app, admin).get('/api/admin/link-lookup')).data).toEqual({ enabled: false });
    expect((await client(app, admin).put('/api/admin/link-lookup', { opId: op(), enabled: true })).data).toEqual({ enabled: true });
    expect((await c().get('/api/me')).data.linkLookup).toBe(true);
  });

  it('an: Titel vorschlagen (auch nach Weiterleitung), Prüfen mit HEAD und GET, „seit“ bleibt beim zweiten Fehlschlag', async () => {
    expect((await c().post(`/api/projects/${pid}/files/link-title`, { url: `${base}/weiter` })).data).toEqual({ title: 'Förderportal Land' });
    expect((await c().post(`/api/projects/${pid}/files/link-title`, { url: `${base}/gibtsnicht` })).data).toEqual({ title: null });
    expect((await client(app, guest.cookie).post(`/api/projects/${pid}/files/link-title`, { url: `${base}/seite` })).status).toBe(403);
    const gone = await create('Weg', `${base}/gibtsnicht`);
    const first = (await c().post(`/api/files/${gone.id}/link-check`, {})).data;
    expect(first).toMatchObject({ ok: false, status: 404, reason: 'gone' });
    expect(first.brokenSince).toBe(first.checkedAt);
    const second = (await c().post(`/api/files/${gone.id}/link-check`, {})).data;
    expect(second.brokenSince).toBe(first.brokenSince);
    const noHead = await create('Ohne HEAD', `${base}/ohne-head`);
    expect((await c().post(`/api/files/${noHead.id}/link-check`, {})).data).toMatchObject({ ok: true, status: 200, reason: null });
    // Die Dateiliste trägt das Ergebnis
    const list = (await c().get(`/api/projects/${pid}/files`)).data;
    const items = (list.items ?? list.files ?? list) as { id: string; linkCheck?: { ok: boolean } }[];
    expect(items.find((x) => x.id === gone.id)?.linkCheck).toMatchObject({ ok: false });
    // tägliche Runde: Ungeprüftes zuerst, Geprüftes nicht noch einmal
    const { checkLinks } = await import('../src/modules/files/linkLookup.js');
    expect(await checkLinks(new Date(), 60, 0)).toBe(1); // „Seite“ aus dem ersten Test
    expect(await checkLinks(new Date(), 60, 0)).toBe(0);
    // nach einem Tag: nur die fehlerhaften erneut, nach einer Woche alle
    expect(await checkLinks(new Date(Date.now() + 25 * 3_600_000), 60, 0)).toBe(1);
    expect(await checkLinks(new Date(Date.now() + 8 * 86_400_000), 60, 0)).toBe(3);
  });
});
