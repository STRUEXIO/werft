import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { ServerMessage } from '@werft/contracts';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** Live matching against a real server with WebSocket (guideline, page 8 and 12) */
dbDescribe('Real time', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let base: string;
  let close: () => Promise<void>;
  let admin: string;
  let ws: string;

  beforeAll(async () => {
    await resetDatabase();
    const { Hono } = await import('hono');
    const { serve } = await import('@hono/node-server');
    const { createNodeWebSocket } = await import('@hono/node-ws');
    const { wsHandlers } = await import('../src/platform/realtime.js');
    const { startEventListeners } = await import('../src/platform/events.js');
    await startEventListeners();
    app = await makeApp();
    const root = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app: root });
    root.get('/api/ws', upgradeWebSocket((c) => wsHandlers(c.req.raw.headers)));
    root.route('/', (await makeApp()) as never);
    const server = serve({ fetch: root.fetch, port: 0, hostname: '127.0.0.1' });
    injectWebSocket(server);
    await new Promise((r) => server.once('listening', r));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((r) => server.close(() => r()));
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    expect((await client(app, admin).get('/api/me')).status).toBe(200);
  });

  afterAll(async () => close?.());

  function connect(cookie: string) {
    const messages: ServerMessage[] = [];
    const sock = new WebSocket(`ws://${base}/api/ws`, { headers: { cookie } } as never);
    sock.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
    const opened = new Promise((r) => (sock.onopen = r));
    const until = async (pred: (m: ServerMessage) => boolean, ms = 4000) => {
      const t0 = Date.now();
      for (;;) {
        const m = messages.find(pred);
        if (m) return m;
        if (Date.now() - t0 > ms) throw new Error(`Zeitüberschreitung, erhalten: ${JSON.stringify(messages)}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    return { sock, messages, opened, until, send: (m: unknown) => sock.send(JSON.stringify(m)) };
  }

  it('Snapshot + Cursor: Events during loading are delivered, not double', async () => {
    const snap = await client(app, admin).get(`/api/workspaces/${ws}/members`);
    // Change after the snapshot but before subscription
    const w = await client(app, admin).get(`/api/workspaces/${ws}`);
    await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.data.version, patch: { name: 'Live' } });
    const c = connect(admin);
    await c.opened;
    c.send({ type: 'subscribe', scope: { type: 'workspace', id: ws }, after: snap.data.cursor });
    const ev = await c.until((m) => m.type === 'event' && m.event.type === 'workspace.updated');
    expect(ev.type === 'event' && (ev.event.payload as { name: string }).name).toBe('Live');
    await c.until((m) => m.type === 'subscribed');
    // Live: next change comes via NOTIFY
    await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.data.version + 1, patch: { name: 'Live 2' } });
    await c.until((m) => m.type === 'event' && (m.event.payload as { name?: string })?.name === 'Live 2');
    const seqs = c.messages.filter((m) => m.type === 'event').map((m) => (m.type === 'event' ? m.event.seq : 0));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    c.sock.close();
  });

  it('requests a snapshot at 501 pending events and replays exactly 500 after advancing one position', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const scope = { type: 'workspace', id: ws } as const;
    await db.insert(schema.event).values(Array.from({ length: 502 }, () => ({
      scopeType: scope.type, scopeId: ws, workspaceId: ws, type: 'workspace.updated' as const, payload: {},
    })));
    const { lastSeq } = await import('../src/platform/events.js');
    const last = await lastSeq(db, scope);
    const seqs = Array.from({ length: 502 }, (_, i) => last - 501 + i);
    const c = connect(admin);
    await c.opened;
    try {
      c.send({ type: 'subscribe', scope, after: seqs[0] });
      await c.until(m => m.type === 'resync');
      expect(c.messages.some(m => m.type === 'event' || m.type === 'subscribed')).toBe(false);
      c.send({ type: 'subscribe', scope, after: seqs[1] });
      await c.until(m => m.type === 'subscribed');
      expect(c.messages.flatMap(m => m.type === 'event' ? [m.event.seq] : [])).toEqual(seqs.slice(2));
    } finally {
      c.sock.close();
    }
  });

  it('Foreign streams cannot be subscribed to', async () => {
    const other = await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Fremd', adminEmail: 'fremd@werft.test' });
    const c = connect(admin);
    await c.opened;
    c.send({ type: 'subscribe', scope: { type: 'workspace', id: other.data.workspace.id }, after: 0 });
    const m = await c.until((x) => x.type === 'revoked');
    expect(m.type).toBe('revoked');
    expect(c.messages.some((x) => x.type === 'event')).toBe(false);
    c.sock.close();
  });

  it('Reception: after initial connection and reconnection, missed notes are reloaded', async () => {
    const member = await inviteNewUser(app, admin, ws, 'eingang-live@werft.test');
    const p = (await client(app, admin).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Eingang' })).data;
    await client(app, admin).post(`/api/projects/${p.id}/members`, { opId: op(), userId: member.id });
    const before = (await client(app, member.cookie).get('/api/notifications/unread')).data.unread;
    async function assign(title: string) {
      const task = (await client(app, admin).post(`/api/projects/${p.id}/tasks`, { opId: op(), title })).data;
      expect((await client(app, admin).patch(`/api/tasks/${task.id}/assignees`, { opId: op(), add: [member.id], remove: [] })).status).toBe(200);
    }
    // Note after the HTTP snapshot before a connection is registered at all.
    await assign('Während des Verbindungsaufbaus');
    const first = connect(member.cookie);
    try {
      await first.until(m => m.type === 'inbox');
      expect((await client(app, member.cookie).get('/api/notifications/unread')).data.unread).toBe(before + 1);
    } finally { first.sock.close(); }
    await assign('Während der Netzunterbrechung');
    const next = connect(member.cookie);
    try {
      // No further technical event necessary: registration on the socket triggers the matching itself.
      await next.until(m => m.type === 'inbox');
      expect((await client(app, member.cookie).get('/api/notifications/unread')).data.unread).toBe(before + 2);
    } finally { next.sock.close(); }
  });

  it('Access is withdrawn: subscription ends, further events no longer arrive', async () => {
    const m = await inviteNewUser(app, admin, ws, 'live@werft.test');
    const c = connect(m.cookie);
    await c.opened;
    c.send({ type: 'subscribe', scope: { type: 'workspace', id: ws }, after: 1_000_000 });
    await c.until((x) => x.type === 'subscribed');
    await client(app, admin).del(`/api/workspaces/${ws}/members/${m.id}`, { opId: op() });
    await c.until((x) => x.type === 'revoked');
    await c.until((x) => x.type === 'me-changed');
    const before = c.messages.length;
    const w = await client(app, admin).get(`/api/workspaces/${ws}`);
    await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.data.version, patch: { name: 'Geheim' } });
    await new Promise((r) => setTimeout(r, 300));
    expect(c.messages.slice(before).some((x) => x.type === 'event')).toBe(false);
    c.sock.close();
  });

  it('Project stream: tasks arrive live; who leaves the project loses the subscription', async () => {
    const m = await inviteNewUser(app, admin, ws, 'projekt@werft.test');
    const p = (await client(app, admin).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Live-Projekt' })).data;
    await client(app, admin).post(`/api/projects/${p.id}/members`, { opId: op(), userId: m.id });
    const snap = await client(app, m.cookie).get(`/api/projects/${p.id}/snapshot`);
    const c = connect(m.cookie);
    await c.opened;
    c.send({ type: 'subscribe', scope: { type: 'project', id: p.id }, after: snap.data.cursor });
    await c.until((x) => x.type === 'subscribed');
    await client(app, admin).post(`/api/projects/${p.id}/tasks`, { opId: op(), title: 'Live-Aufgabe' });
    const ev = await c.until((x) => x.type === 'event' && x.event.type === 'task.changed');
    expect(ev.type === 'event' && (ev.event.payload as { title: string }).title).toBe('Live-Aufgabe');
    await client(app, admin).del(`/api/projects/${p.id}/members/${m.id}`, { opId: op() });
    await c.until((x) => x.type === 'revoked' && x.scope.type === 'project');
    const before = c.messages.length;
    await client(app, admin).post(`/api/projects/${p.id}/tasks`, { opId: op(), title: 'Geheim' });
    await new Promise((r) => setTimeout(r, 300));
    expect(c.messages.slice(before).some((x) => x.type === 'event')).toBe(false);
    // Strangers can not subscribe to the project stream in the first place
    c.send({ type: 'subscribe', scope: { type: 'project', id: p.id }, after: 0 });
    await new Promise((r) => setTimeout(r, 200));
    expect(c.messages.slice(before).some((x) => x.type === 'event')).toBe(false);
    c.sock.close();
  });

  it('Presence (P9): who is in the project and what task is open – only for subscribers, away at closing', async () => {
    const m = await inviteNewUser(app, admin, ws, 'praesenz@werft.test');
    const fremd = await inviteNewUser(app, admin, ws, 'fremd-praesenz@werft.test');
    const p = (await client(app, admin).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Präsenz' })).data;
    await client(app, admin).post(`/api/projects/${p.id}/members`, { opId: op(), userId: m.id });
    const t = (await client(app, admin).post(`/api/projects/${p.id}/tasks`, { opId: op(), title: 'Offen' })).data;
    const scope = { type: 'project', id: p.id };
    const a = connect(admin);
    const b = connect(m.cookie);
    const x = connect(fremd.cookie);
    await Promise.all([a.opened, b.opened, x.opened]);
    a.send({ type: 'subscribe', scope, after: 0 });
    b.send({ type: 'subscribe', scope, after: 0 });
    await a.until((msg) => msg.type === 'subscribed');
    await b.until((msg) => msg.type === 'subscribed');
    // Without a subscription, a message does not count (another project)
    x.send({ type: 'presence', projectId: p.id, taskId: null });
    a.send({ type: 'presence', projectId: p.id, taskId: null });
    b.send({ type: 'presence', projectId: p.id, taskId: t.id });
    const both = (await a.until(
      (msg) => msg.type === 'presence' && msg.people.length === 2 && msg.people.some((x) => x.taskIds.includes(t.id)),
    )) as Extract<ServerMessage, { type: 'presence' }>;
    expect(both.people.map((x) => x.userId).sort()).toEqual([m.id, both.people.find((x) => x.userId !== m.id)!.userId].sort());
    expect(x.messages.some((msg) => msg.type === 'presence')).toBe(false);
    a.messages.length = 0;
    b.sock.close();
    await a.until((msg) => msg.type === 'presence' && msg.people.length === 1);
    a.sock.close();
    x.sock.close();
  });

  it('without registration, the connection is closed', async () => {
    const sock = new WebSocket(`ws://${base}/api/ws`);
    const code = await new Promise<number>((r) => (sock.onclose = (e) => r(e.code)));
    expect(code).toBe(4401);
  });

  it('batches task replay only on request and resumes from an individual event cursor', async () => {
    const api = client(app, admin);
    const p = (await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Batch replay' })).data;
    const scope = { type: 'project', id: p.id };
    const after = (await api.get(`/api/projects/${p.id}/snapshot`)).data.cursor;
    const titles = Array.from({ length: 53 }, (_, i) => 'Replay ' + i);
    const result = await api.post(`/api/projects/${p.id}/tasks/bulk`, { opId: op(), titles });
    expect(result.status).toBe(201);
    async function replay(cursor: number, taskBatches?: boolean) {
      const c = connect(admin);
      await c.opened;
      try {
        c.send({ type: 'subscribe', scope, after: cursor, taskBatches });
        await c.until(m => m.type === 'subscribed');
        const frames = c.messages.filter(m => m.type === 'task-batch');
        const events = c.messages.flatMap(m => m.type === 'task-batch' ? m.items : m.type === 'event' ? [m] : [])
          .map(m => m.event).filter(e => e.type === 'task.changed');
        return { frames, events };
      } finally {
        c.sock.close();
      }
    }
    const legacy = await replay(after);
    expect(legacy.frames).toHaveLength(0);
    expect(legacy.events.map(e => e.entityId)).toEqual(result.data.items.map((t: { id: string }) => t.id));
    const grouped = await replay(after, true);
    expect(grouped.frames.map(f => f.items.length)).toEqual([50, 3]);
    expect(grouped.events).toEqual(legacy.events);
    const resumed = await replay(grouped.events[20]!.seq, true);
    expect(resumed.events).toEqual(legacy.events.slice(21));
  });

  it('filters a replay for a task-only guest before constructing frames', async () => {
    const api = client(app, admin);
    const p = (await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Restricted replay' })).data;
    const path = '/api/projects/' + p.id;
    const tasks = (await api.post(path + '/tasks/bulk', { opId: op(), titles: ['First', 'Hidden', 'Last'] })).data.items;
    const allowed = [tasks[0].id, tasks[2].id];
    const invite = await api.post(path + '/guests', {
      opId: op(), email: 'replay@guest.test', access: 'comment', wholeProject: false, taskIds: allowed,
    });
    const joined = await client(app).post('/api/invitations/' + invite.data.acceptUrl.split('/').pop() + '/accept', {
      name: 'Guest', password: crypto.randomUUID(),
    });
    const cookie = cookieFrom(joined.res);
    const after = (await client(app, cookie).get(path + '/snapshot')).data.cursor;
    for (const task of tasks) {
      const updated = await api.patch('/api/tasks/' + task.id, {
        opId: op(), expectedVersion: task.version, patch: { title: task.title + ' updated' },
      });
      expect(updated.status).toBe(200);
    }
    const c = connect(cookie);
    await c.opened;
    try {
      c.send({ type: 'subscribe', scope: { type: 'project', id: p.id }, after, taskBatches: true });
      await c.until(m => m.type === 'subscribed');
      expect(c.messages.flatMap(m => m.type === 'task-batch' ? m.items.map(i => i.event.entityId) : [])).toEqual(allowed);
      expect(JSON.stringify(c.messages)).not.toContain(tasks[1].id);
    } finally {
      c.sock.close();
    }
  });
});
