import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  let admin: string;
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

  it('deduplicates three task submissions, rejects stale writes and retries with the same delivery ID', async () => {
    const owner = as(ana);
    const project = (await owner.post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Connector' })).data.id;
    const token = (await owner.post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Connector', scope: 'write', expiresInDays: 90 })).data.secret;
    const root = '/api/projects/' + project;
    const config = await cfg();
    const previous = config.webhookAllowPrivate;
    config.webhookAllowPrivate = true;
    const id = randomUUID();
    try {
      expect((await owner.post(root + '/webhooks', { opId: op(), id, url: `http://127.0.0.1:${port}/hook`, groups: ['tasks'] })).status).toBe(201);
      const message = { opId: op(), title: 'Private fixture' };
      const ids = new Set<string>();
      for (let n = 0; n < 3; n++) {
        const response = await bearer(token, 'POST', root + '/tasks', message);
        expect(response.status).toBe(201);
        ids.add((await response.json()).id);
      }
      expect(ids.size).toBe(1);
      const path = '/api/tasks/' + [...ids][0];
      const task = await (await bearer(token, 'GET', path)).json();
      const change = (title: string) => bearer(token, 'PATCH', path, { opId: op(), expectedVersion: task.version, patch: { title } });
      expect((await change('Current fixture')).status).toBe(200);
      expect((await change('Stale fixture')).status).toBe(409);
      expect((await (await bearer(token, 'GET', path)).json()).title).toBe('Current fixture');
      reply = 503;
      await deliver();
      expect(got).toHaveLength(1);
      reply = 200;
      await deliver(new Date(Date.now() + 31000));
      await deliver(new Date(Date.now() + 62000));
      const events = got.map(r => JSON.parse(r.body));
      expect(events).toHaveLength(3);
      expect(events[0]).toEqual(events[1]);
      expect(events[0].id).not.toBe(events[2].id);
      for (const event of events) {
        expect(event).toMatchObject({ entityId: task.id, projectId: project });
        expect(Object.keys(event).sort()).toEqual(['at', 'entityId', 'id', 'projectId', 'type']);
      }
      expect(JSON.stringify((await owner.get(root + '/webhooks')).data)).not.toContain('fixture');
    } finally {
      await owner.post('/api/webhooks/' + id + '/remove', { opId: op() });
      reply = 200;
      got.length = 0;
      config.webhookAllowPrivate = previous;
    }
  });

  it('stops a queued batch when the recipient is revoked during the first delivery', async () => {
    const owner = as(ana);
    const config = await cfg();
    const previous = config.webhookAllowPrivate;
    config.webhookAllowPrivate = true;
    const id = randomUUID();
    let received = 0;
    let status = 0;
    const receiver = createServer(async (req, res) => {
      req.resume();
      if (++received === 1) status = (await owner.post('/api/webhooks/' + id + '/remove', { opId: op() })).status;
      res.end('ok');
    });
    try {
      await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve));
      const url = 'http://127.0.0.1:' + (receiver.address() as { port: number }).port + '/hook';
      const root = '/api/projects/' + pid;
      expect((await owner.post(root + '/webhooks', { opId: op(), id, url, groups: ['tasks'] })).status).toBe(201);
      for (const title of ['First', 'Queued']) expect((await owner.post(root + '/tasks', { opId: op(), title })).status).toBe(201);
      await deliver();
      expect(status).toBe(200);
      expect(received).toBe(1);
    } finally {
      receiver.close();
      config.webhookAllowPrivate = previous;
    }
  });

  it('starts a new destination at the switch and retries a lost acknowledgement with the same ID', async () => {
    const owner = as(ana);
    const config = await cfg();
    const previous = config.webhookAllowPrivate;
    const id = randomUUID();
    const endpoint = '/api/webhooks/' + id;
    const root = '/api/projects/' + pid;
    const attempts: string[] = [];
    const processed = new Map<string, string>();
    const receiver = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const key = String(req.headers['x-werft-delivery']);
        attempts.push(key);
        if (!processed.has(key)) processed.set(key, JSON.parse(body).entityId);
        if (attempts.length === 1) res.destroy();
        else res.end('ok');
      });
    });
    let switched = 0;
    let oldCount = 0;
    const target = (s: Server) => 'http://127.0.0.1:' + (s.address() as { port: number }).port + '/hook';
    const old = createServer(async (req, res) => {
      req.resume();
      if (++oldCount === 1) {
        const response = await owner.patch(endpoint, { opId: op(), expectedVersion: 1, patch: { url: target(receiver) } });
        switched = response.status;
      }
      res.end('ok');
    });
    const create = async (title: string) => {
      const result = await owner.post(root + '/tasks', { opId: op(), title });
      expect(result.status).toBe(201);
      return result.data.id;
    };
    try {
      config.webhookAllowPrivate = true;
      for (const s of [old, receiver]) await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
      expect((await owner.post(root + '/webhooks', { opId: op(), id, url: target(old), groups: ['tasks'] })).status).toBe(201);
      await create('Before switch');
      await create('Queued before switch');
      await deliver();
      expect(switched).toBe(200);
      expect(oldCount).toBe(1);
      const first = await create('After switch');
      const second = await create('Pending acknowledgement');
      const now = Date.now() + 180000;
      await deliver(new Date(now));
      expect([...processed.values()]).toEqual([first]);
      await deliver(new Date(now + 1000));
      expect(attempts).toHaveLength(1);
      await deliver(new Date(now + 31000));
      await deliver(new Date(now + 62000));
      expect(attempts).toHaveLength(3);
      expect(attempts[1]).toBe(attempts[0]);
      expect([...processed.values()]).toEqual([first, second]);
      expect(oldCount).toBe(1);
      expect((await owner.get(root + '/webhooks')).data.items[0].state).toBe('ok');
    } finally {
      await owner.post(endpoint + '/remove', { opId: op() });
      old.close();
      receiver.close();
      config.webhookAllowPrivate = previous;
    }
  });

  it('replays a committed delivery after receiver process death without repeating the action', async () => {
    const owner = as(ana);
    const config = await cfg();
    const previous = config.webhookAllowPrivate;
    const id = randomUUID();
    const root = '/api/projects/' + pid;
    const dir = await mkdtemp(join(tmpdir(), 'werft-receiver-'));
    let child: ChildProcess | undefined;
    async function start(port: number, mode: string) {
      child = fork(new URL('./fixtures/webhook-receiver.mjs', import.meta.url),
        [join(dir, 'events.db'), String(port), mode], { execArgv: ['--experimental-sqlite'], env: {} });
      const ready = once(child, 'message');
      const exited = once(child, 'exit');
      const [bound] = await Promise.race([ready, exited]);
      expect(bound).toBeGreaterThan(0);
      if (port) expect(bound).toBe(port);
      return { port: bound as number, exited };
    }
    try {
      config.webhookAllowPrivate = true;
      const receiver = await start(0, 'crash');
      const url = 'http://127.0.0.1:' + receiver.port + '/hook';
      expect((await owner.post(root + '/webhooks', { opId: op(), id, url, groups: ['tasks'] })).status).toBe(201);
      const tasks = [];
      for (const title of ['Committed before crash', 'Still queued']) {
        const result = await owner.post(root + '/tasks', { opId: op(), title });
        expect(result.status).toBe(201);
        tasks.push(result.data.id);
      }
      const now = Date.now() + 180000;
      await deliver(new Date(now));
      expect(await receiver.exited).toEqual([null, 'SIGKILL']);
      await start(receiver.port, 'resume');
      const read = async () => (await fetch(url)).json() as Promise<{ attempts: string[]; actions: string[] }>;
      const saved = await read();
      expect(saved.actions).toEqual([tasks[0]]);
      expect(saved.attempts).toHaveLength(1);
      await deliver(new Date(now + 31000));
      await deliver(new Date(now + 62000));
      const result = await read();
      expect(result.attempts).toHaveLength(3);
      expect(result.attempts.slice(0, 2)).toEqual([saved.attempts[0], saved.attempts[0]]);
      expect(result.actions).toEqual(tasks);
      expect((await owner.get(root + '/webhooks')).data.items.find((hook: { id: string }) => hook.id === id).state).toBe('ok');
    } finally {
      config.webhookAllowPrivate = previous;
      if (child && child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit');
        child.kill();
        await stopped;
      }
      await rm(dir, { recursive: true, force: true });
      await owner.post('/api/webhooks/' + id + '/remove', { opId: op() });
    }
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
    // Workspace restrictions also apply to manual test messages.
    const policies = '/api/workspaces/' + ws + '/policies';
    const manager = client(app, admin);
    const setPolicy = async (value: { webhooks?: boolean }) => {
      const current = (await manager.get(policies)).data;
      expect((await manager.put(policies, { opId: op(), expectedVersion: current.version, policies: value })).status).toBe(200);
    };
    await setPolicy({ webhooks: false });
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0]).toMatchObject({ state: 'paused', blockedBy: 'policy' });
    expect((await as(ana).post(`/api/webhooks/${hook.id}/test`, {})).status).toBe(403);
    expect(got).toHaveLength(0);
    await setPolicy({});
    // Emergency block paused
    await as(ana).post(`/api/projects/${pid}/external-lock`, { opId: op(), reason: 'Test' });
    expect((await as(ana).post(`/api/webhooks/${hook.id}/test`, {})).status).toBe(403);
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'während der Sperre' });
    await deliver();
    expect(got).toHaveLength(0);
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items[0]).toMatchObject({ state: 'paused', blockedBy: 'emergency' });
    // External access: visible and terminable
    const ext = (await as(ana).get('/api/external-access')).data.items.find((i: { type: string }) => i.type === 'webhook');
    expect(ext).toMatchObject({ who: `127.0.0.1:${port}`, state: 'locked' });
    expect((await as(ana).post('/api/external-access/revoke', { opId: op(), id: ext.id })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/webhooks`)).data.items).toHaveLength(0);
  });
});
