import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0274: MCP server. Only with an API access; read-only accesses see only reading tools; every tool goes through the
 * normal routes (permissions, validation, versions). No tool deletes.
 */
dbDescribe('MCP-Server (ADR 0274)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let secret: Project;
  let write: string;
  let read: string;
  let benRead: string;
  type Project = { id: string };
  const as = (u: User) => client(app, u.cookie);
  let n = 0;
  const rpc = async (token: string | null, method: string, params?: Record<string, unknown>, id: number | null = ++n) => {
    const r = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) }),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args });
    return r.body.result as { isError: boolean; structuredContent: any; content: { text: string }[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const token = async (u: User, scope: 'read' | 'write') => (await as(u).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: `MCP ${scope}`, scope, expiresInDays: 30 })).data.secret as string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    secret = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Geheim' })).data;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    write = await token(ana, 'write');
    read = await token(ana, 'read');
    benRead = await token(ben, 'read');
  });

  it('verlangt einen API-Zugang und spricht JSON-RPC', async () => {
    expect((await rpc(null, 'initialize')).status).toBe(401);
    expect((await rpc('werft_falsch', 'initialize')).status).toBe(401);
    const init = await rpc(write, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'werft' } });
    expect((await rpc(write, 'notifications/initialized', undefined, null)).status).toBe(202);
    expect((await rpc(write, 'ping')).body.result).toEqual({});
    expect((await rpc(write, 'gibt/es/nicht')).body.error.code).toBe(-32601);
    expect((await app.request('/mcp')).status).toBe(405);
  });

  it('Lesezugang sieht nur lesende Werkzeuge; kein Werkzeug löscht', async () => {
    const all = (await rpc(write, 'tools/list')).body.result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    const ro = (await rpc(read, 'tools/list')).body.result.tools as { name: string }[];
    expect(all.map((t) => t.name)).toEqual(expect.arrayContaining(['list_projects', 'get_project', 'list_tasks', 'get_task', 'search', 'my_day', 'create_task', 'update_task', 'add_comment', 'add_checklist_item']));
    expect(ro.map((t) => t.name)).not.toContain('create_task');
    expect(all.every((t) => !t.annotations.destructiveHint)).toBe(true);
    expect(all.some((t) => /delete|remove|archive/.test(t.name))).toBe(false);
    const denied = await rpc(read, 'tools/call', { name: 'create_task', arguments: { projectId: pid, title: 'x' } });
    expect(denied.body.error.message).toMatch(/nur lesen/);
  });

  it('liest und schreibt über die normalen Wege', async () => {
    const projects = (await tool(write, 'list_projects')).structuredContent.projects as { id: string; name: string }[];
    expect(projects.map((p) => p.name).sort()).toEqual(['Geheim', 'Messe']);
    const project = (await tool(write, 'get_project', { projectId: pid })).structuredContent;
    expect(project.members.map((m: { email: string }) => m.email)).toEqual(expect.arrayContaining(['ana@werft.test', 'ben@werft.test']));

    const created = await tool(write, 'create_task', { projectId: pid, title: 'Stand bauen', description: 'Mit Strom', dueDate: '2027-03-01', priority: 'hoch', assignees: ['ben@werft.test'] });
    expect(created.isError).toBe(false);
    const t = created.structuredContent;
    expect(t).toMatchObject({ title: 'Stand bauen', dueDate: '2027-03-01', priority: 'hoch', assignees: [expect.any(String)], description: 'Mit Strom', done: false });
    expect(t.key).toMatch(/-1$/);
    expect(t.url).toContain(`/p/${pid}?aufgabe=${t.id}`);

    const unknown = await tool(write, 'create_task', { projectId: pid, title: 'x', assignees: ['fremd@nirgends.test'] });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toMatch(/kein Mitglied/);
    expect((await tool(write, 'create_task', { projectId: pid, title: 'x', dueDate: '3.11.2027' })).isError).toBe(true);

    expect((await tool(write, 'add_comment', { task: t.key, text: 'Strom ist bestellt.' })).isError).toBe(false);
    expect((await tool(write, 'add_checklist_item', { task: t.id, text: 'Kabeltrommel' })).isError).toBe(false);
    const done = await tool(write, 'update_task', { task: t.key, done: true, priority: null });
    expect(done.structuredContent).toMatchObject({ done: true, priority: null });
    // stale version → refused like in the interface
    const stale = await tool(write, 'update_task', { task: t.id, expectedVersion: t.version, title: 'Neu' });
    expect(stale.isError).toBe(true);

    const full = (await tool(read, 'get_task', { task: t.key })).structuredContent;
    expect(full.checklist).toEqual([{ text: 'Kabeltrommel', done: false }]);
    expect(full.comments.map((c: { text: string }) => c.text)).toEqual(['Strom ist bestellt.']);
    const done2 = (await tool(read, 'list_tasks', { projectId: pid, state: 'done' })).structuredContent.tasks;
    expect(done2.map((x: { title: string }) => x.title)).toEqual(['Stand bauen']);
    const found = (await tool(read, 'search', { query: 'Stand' })).structuredContent;
    expect(JSON.stringify(found)).toContain('Stand bauen');
  });

  it('sieht nur, was die Person sieht', async () => {
    const projects = (await tool(benRead, 'list_projects')).structuredContent.projects as { name: string }[];
    expect(projects.map((p) => p.name)).toEqual(['Messe']);
    const r = await tool(benRead, 'get_project', { projectId: secret.id });
    expect(r.isError).toBe(true);
    const day = (await tool(benRead, 'my_day')).structuredContent;
    expect(day).toHaveProperty('open');
  });
});
