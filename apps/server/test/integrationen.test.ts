import { randomUUID, createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Integrations (G12, ADR 0095): API accesses act as the person (view, rights), only reading or writing, never
 * account/accesses/webhooks/administration; revocation and expiration act immediately; guests get none.
 * Webhooks: only line, signed, only identifiers (no titles), only selected types, repetition, stop after 24 h,
 * emergency block paused, “external accesses” shows and terminates them; internal addresses blocked.
 */
dbDescribe('Integrations', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let server: Server;
  let port = 0;
  let reply = 200;
  const got: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  const as = (u: User) => client(app, u.cookie);
  const bearer = (token: string, method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const cfg = async () => (await import('../src/app/config.js')).config as { webhookAllowPrivate: boolean };
  const deliver = async (now?: Date) => (await import('../src/modules/integrations/webhooks.js')).deliverWebhooks(now);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Relaunch' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kim Kunde', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push({ headers: req.headers, body });
        res.statusCode = reply;
        res.end('ok');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => server?.close());

  it('API access: unique secret, acting as the person, reading/writing, blocked ways, revocation', async () => {
    const opId = op();
    const id = randomUUID();
    const created = await as(ana).post('/api/me/tokens', { opId, id, name: 'Auswertung', scope: 'read', expiresInDays: 90 });
    expect(created.status).toBe(201);
    const secret = created.data.secret as string;
    expect(secret).toMatch(/^werft_/);
    // Repeat the same operation: no more secret
    expect((await as(ana).post('/api/me/tokens', { opId, id, name: 'Auswertung', scope: 'read', expiresInDays: 90 })).data.secret).toBeNull();
    const list = (await as(ana).get('/api/me/tokens')).data.items;
    expect(JSON.stringify(list)).not.toContain(secret);
    expect(list[0]).toMatchObject({ name: 'Auswertung', scope: 'read', prefix: secret.slice(0, 12) });
    // Reading like the person
    const me = await bearer(secret, 'GET', '/api/me');
    expect(me.status).toBe(200);
    expect((await me.json()).user.id).toBe(ana.id);
    expect((await bearer(secret, 'GET', `/api/projects/${pid}`)).status).toBe(200);
    // Only read
    expect((await bearer(secret, 'POST', `/api/projects/${pid}/tasks`, { opId: op(), title: 'per API' })).status).toBe(403);
    // blocked paths
    for (const [m, path] of [['GET', '/api/me/tokens'], ['GET', '/api/external-access'], ['GET', `/api/projects/${pid}/webhooks`], ['GET', '/api/admin/users']] as const) expect((await bearer(secret, m, path)).status, path).toBe(403);
    // Writing access
    const w = (await as(ana).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Import', scope: 'write', expiresInDays: null })).data.secret as string;
    expect((await bearer(w, 'PUT', `/api/projects/${pid}/pending-members/${randomUUID()}`, { opId: op() })).status).toBe(403);
    const t = await bearer(w, 'POST', `/api/projects/${pid}/tasks`, { opId: op(), title: 'per API angelegt' });
    expect(t.status).toBe(201);
    // a another project remains hidden (as with the person)
    const other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bens Projekt' })).data.id;
    expect((await bearer(w, 'GET', `/api/projects/${other}`)).status).toBe(404);
    // Revocation, nonsense, expiration
    expect((await as(ana).post(`/api/me/tokens/${id}/revoke`, {})).status).toBe(200);
    expect((await bearer(secret, 'GET', '/api/me')).status).toBe(401);
    expect((await bearer('werft_gibtesnicht', 'GET', '/api/me')).status).toBe(401);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const e = (await as(ana).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'kurz', scope: 'read', expiresInDays: 30 })).data;
    await db.update(schema.apiToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.apiToken.id, e.token.id));
    expect((await bearer(e.secret, 'GET', '/api/me')).status).toBe(401);
    // Guests do not get any
    expect((await as(gast).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'x', scope: 'read', expiresInDays: 30 })).status).toBe(403);
  });

  it('Webhook: only line; signed; only identifiers; only selected types; internal addresses blocked', async () => {
    const c = await cfg();
    expect((await as(ben).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: 'https://hooks.example.test/x', groups: ['tasks'] })).status).toBe(403);
    // without sharing: no http address, no internal goals
    c.webhookAllowPrivate = false;
    expect((await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: `http://127.0.0.1:${port}/hook`, groups: ['tasks'] })).status).toBe(422);
    const internal = (await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: `https://127.0.0.1:${port}/hook`, groups: ['tasks'] })).data.webhook;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'löst aus' });
    await deliver();
    const blocked = (await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items.find((h: { id: string }) => h.id === internal.id);
    expect(blocked.state).toBe('failing');
    expect(blocked.deliveries[0].error).toMatch(/internen Netz/);
    expect(got).toHaveLength(0);
    await as(ana).post(`/api/webhooks/${internal.id}/remove`, { opId: op() });
    // also about a name that resolves internally (checking when connecting)
    const named = (await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: `https://localhost:${port}/hook`, groups: ['tasks'] })).data.webhook;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'löst wieder aus' });
    await deliver();
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items.find((h: { id: string }) => h.id === named.id).deliveries[0].error).toMatch(/internen Netz/);
    await as(ana).post(`/api/webhooks/${named.id}/remove`, { opId: op() });
    expect(got).toHaveLength(0);

    c.webhookAllowPrivate = true;
    const created = await as(ana).post(`/api/projects/${pid}/webhooks`, { opId: op(), id: randomUUID(), url: `http://127.0.0.1:${port}/hook`, groups: ['tasks'] });
    expect(created.status).toBe(201);
    const secret = created.data.secret as string;
    const hook = created.data.webhook;
    // The events before the creation do not come after (no backlog)
    await deliver();
    expect(got).toHaveLength(0);
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheimer Titel' })).data;
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Seite' });
    expect(await deliver()).toBeGreaterThan(0);
    expect(got.length).toBeGreaterThan(0);
    const first = got[0]!;
    const body = JSON.parse(first.body);
    expect(body).toMatchObject({ type: 'task.changed', projectId: pid, entityId: task.id });
    expect(first.body).not.toContain('Geheimer Titel');
    expect(got.some((g) => JSON.parse(g.body).type.startsWith('page.'))).toBe(false);
    const ts = first.headers['x-werft-timestamp'] as string;
    expect(first.headers['x-werft-signature']).toBe(`sha256=${createHmac('sha256', secret).update(`${ts}.${first.body}`).digest('hex')}`);
    // second pass does not double-down
    const n = got.length;
    await deliver();
    expect(got).toHaveLength(n);
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0]).toMatchObject({ id: hook.id, state: 'ok' });
  });

  it('Webhook: errors are repeated and stopped after 24 hours; emergency block paused; external accesses terminated', async () => {
    const hook = (await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0];
    reply = 500;
    got.length = 0;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'eins' });
    await deliver();
    let h = (await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0];
    expect(h.state).toBe('failing');
    expect(h.deliveries[0]).toMatchObject({ ok: false, status: 500 });
    // Not yet due
    await deliver();
    expect(got).toHaveLength(1);
    // 25 hours later: stopped
    await deliver(new Date(Date.now() + 25 * 3_600_000));
    h = (await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0];
    expect(h.state).toBe('stopped');
    // Turn on again: new from now
    reply = 200;
    got.length = 0;
    const on = await as(ana).patch(`/api/webhooks/${hook.id}`, { opId: op(), expectedVersion: h.version, patch: { active: true } });
    expect(on.data.state).toBe('ok');
    await deliver();
    expect(got).toHaveLength(0);
    // Emergency block paused
    await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test' });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'während der Sperre' });
    await deliver();
    expect(got).toHaveLength(0);
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0].state).toBe('paused');
    // External access: visible and terminable
    const ext = (await as(ana).get('/api/external-access')).data.items.find((i: { type: string }) => i.type === 'webhook');
    expect(ext).toMatchObject({ who: `127.0.0.1:${port}`, state: 'locked' });
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: ext.id })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items).toHaveLength(0);
  });
});
