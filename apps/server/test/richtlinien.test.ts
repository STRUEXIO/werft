import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * F7, ADR 0282: policies (instance and workspace, workspace only stricter), delegated administration (users, audit,
 * workspaces) without takeover of admin accounts, console with metadata only.
 */
dbDescribe('Guidelines and Delegated Management (ADR 0282)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let adminId: string;
  let ana: User; // workspace admin
  let ben: User; // member, later delegated
  let pid: string;
  const as = (cookie: string) => client(app, cookie);
  const wsPolicies = async () => (await as(ana.cookie).get(`/api/workspaces/${ws}/policies`)).data;
  const instance = async () => (await as(admin).get('/api/admin/policies')).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    adminId = (await as(admin).get('/api/me')).data.user.id;
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test', 'admin');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
  });

  it('Workspace policy: Calendar subscriptions from – new not possible, existing rest', async () => {
    const feed = await as(ana.cookie).post(`/api/projects/${pid}/calendar-feed`, { opId: op() });
    const path = new URL(feed.data.url).pathname;
    expect((await app.request(path)).status).toBe(200);
    expect((await as(ben.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: 1, policies: { calendarFeeds: false } })).status).toBe(403);
    const p = await wsPolicies();
    expect(p.effective.calendarFeeds).toBe(true);
    const saved = await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: p.version, policies: { calendarFeeds: false, guests: false } });
    expect(saved.status).toBe(200);
    expect(saved.data.effective).toMatchObject({ calendarFeeds: false, guests: false, shareLinks: true });
    expect((await app.request(path)).status).toBe(404);
    const again = await as(ana.cookie).post(`/api/projects/${pid}/calendar-feed`, { opId: op() });
    expect(again.status).toBe(403);
    expect(again.data.message).toMatch(/Richtlinie/);
    expect((await as(ana.cookie).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'comment', wholeProject: true, areaIds: [] })).status).toBe(403);
    // switched on again: the existing subscription works again
    await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await wsPolicies()).version, policies: {} });
    expect((await app.request(path)).status).toBe(200);
  });

  it('Instance Policy: API access from – no creation, no access; Workspace can only be more stringent', async () => {
    const secret = (await as(ana.cookie).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Skript', scope: 'read', expiresInDays: 30 })).data.secret as string;
    const viaToken = () => app.request(`/api/projects/${pid}`, { headers: { authorization: `Bearer ${secret}` } });
    expect((await viaToken()).status).toBe(200);
    // workspace off: requests into this workspace refused
    await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await wsPolicies()).version, policies: { apiTokens: false } });
    expect((await viaToken()).status).toBe(403);
    await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await wsPolicies()).version, policies: {} });
    expect((await viaToken()).status).toBe(200);
    // instance off: workspace "on" does not help
    expect((await as(ana.cookie).put('/api/admin/policies', { opId: op(), expectedVersion: (await instance()).version, policies: { apiTokens: false } })).status).toBe(403);
    const r = await as(admin).put('/api/admin/policies', { opId: op(), expectedVersion: (await instance()).version, policies: { apiTokens: false } });
    expect(r.status).toBe(200);
    expect(r.data.instance.apiTokens).toBe(false);
    expect((await wsPolicies()).effective.apiTokens).toBe(false);
    expect((await viaToken()).status).toBe(401);
    expect((await as(ana.cookie).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Neu', scope: 'read', expiresInDays: 30 })).status).toBe(403);
    await as(admin).put('/api/admin/policies', { opId: op(), expectedVersion: (await instance()).version, policies: {} });
    expect((await viaToken()).status).toBe(200);
  });

  it('ADR 0375: API from within the workspace – even cross-sectional paths show nothing of it', async () => {
    await as(ana.cookie).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ben.cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Querschnittsgeheimnis', assigneeIds: [ana.id], dueDate: '2026-12-22' });
    const secret = (await as(ana.cookie).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'Quer', scope: 'read', expiresInDays: 30 })).data.secret as string;
    const get = async (path: string) => JSON.stringify(await (await app.request(path, { headers: { authorization: `Bearer ${secret}` } })).json());
    const paths = ['/api/search?q=Querschnittsgeheimnis', '/api/notifications', '/api/me/day', `/api/me/recent?workspace=${ws}`];
    await as(ana.cookie).post('/api/me/recent', { opId: op(), kind: 'project', id: pid }).catch(() => undefined);
    expect(await get(paths[0]!)).toContain('Querschnittsgeheimnis');
    expect(await get(paths[1]!)).toContain('Querschnittsgeheimnis');
    expect(await get(paths[2]!)).toContain('Querschnittsgeheimnis');
    await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await wsPolicies()).version, policies: { apiTokens: false } });
    for (const path of paths) expect(await get(path)).not.toContain('Querschnittsgeheimnis');
    expect(await get('/api/notifications/unread')).toBe('{"unread":0}');
    expect((await app.request('/api/assistant', { headers: { authorization: `Bearer ${secret}` } })).status).toBe(403);
    expect(await get('/api/me/day/blocks?today=2026-12-22')).not.toContain('Messe');
    // Everything in the browser remains visible
    expect(JSON.stringify((await as(ana.cookie).get('/api/search?q=Querschnittsgeheimnis')).data)).toContain('Querschnittsgeheimnis');
    expect(JSON.stringify((await as(ana.cookie).get('/api/notifications')).data)).toContain('Querschnittsgeheimnis');
    await as(ana.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: (await wsPolicies()).version, policies: {} });
  });

  it('Delegated User Management: normal accounts yes, management accounts and admin rights no', async () => {
    expect((await as(ben.cookie).get('/api/admin/users')).status).toBe(403);
    const users = (await as(admin).get('/api/admin/users')).data.items as { id: string; updatedAt: string }[];
    const benRow = users.find((u) => u.id === ben.id)!;
    expect((await as(admin).put(`/api/admin/users/${ben.id}`, { opId: op(), expectedVersion: benRow.updatedAt, isInstanceAdmin: false, adminScopes: ['users', 'audit'] })).status).toBe(200);
    expect((await as(ben.cookie).get('/api/me')).data.user.adminScopes).toEqual(['users', 'audit']);
    expect((await as(ben.cookie).get('/api/admin/users')).status).toBe(200);
    expect((await as(ben.cookie).get('/api/admin/audit')).status).toBe(200);
    expect((await as(ben.cookie).get('/api/admin/storage')).status).toBe(403);
    expect((await as(ben.cookie).get('/api/admin/workspace-overview')).status).toBe(403);
    // no self-promotion, no changes to admin rights
    const fresh = (await as(admin).get('/api/admin/users')).data.items as { id: string; updatedAt: string }[];
    expect((await as(ben.cookie).put(`/api/admin/users/${ben.id}`, { opId: op(), expectedVersion: fresh.find((u) => u.id === ben.id)!.updatedAt, isInstanceAdmin: true })).status).toBe(403);
    // ordinary account: end sessions allowed; instance admin: refused
    const cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    const caraRow = ((await as(ben.cookie).get('/api/admin/users')).data.items as { id: string; updatedAt: string }[]).find((u) => u.id === cara.id)!;
    expect((await as(ben.cookie).post(`/api/admin/users/${cara.id}/end-sessions`, { opId: op(), expectedVersion: caraRow.updatedAt })).status).toBe(200);
    const adminRow = ((await as(ben.cookie).get('/api/admin/users')).data.items as { id: string; updatedAt: string }[]).find((u) => u.id === adminId)!;
    expect((await as(ben.cookie).post(`/api/admin/users/${adminId}/end-sessions`, { opId: op(), expectedVersion: adminRow.updatedAt })).status).toBe(403);
    // workspace membership: member yes, admin no
    const ws2 = (await as(admin).post('/api/workspaces', { opId: op(), name: 'Zweite' })).data.workspace.id as string;
    expect((await as(ben.cookie).post(`/api/admin/users/${cara.id}/workspaces`, { opId: op(), workspaceId: ws2, role: 'admin' })).status).toBe(403);
    const assigned = await as(ben.cookie).post(`/api/admin/users/${cara.id}/workspaces`, { opId: op(), workspaceId: ws2, role: 'member' });
    expect(assigned.status, JSON.stringify(assigned.data)).toBe(201);
  });

  it('Console: Workspaces with metrics, without content; delegated policies per workspace', async () => {
    const benRow = ((await as(admin).get('/api/admin/users')).data.items as { id: string; updatedAt: string }[]).find((u) => u.id === ben.id)!;
    await as(admin).put(`/api/admin/users/${ben.id}`, { opId: op(), expectedVersion: benRow.updatedAt, isInstanceAdmin: false, adminScopes: ['workspaces'] });
    const o = await as(ben.cookie).get('/api/admin/workspace-overview');
    expect(o.status).toBe(200);
    const row = o.data.items.find((w: { id: string }) => w.id === ws);
    expect(row).toMatchObject({ projects: 1, external: { calendarFeeds: 1 }, policies: { apiTokens: true } });
    expect(row.members).toBeGreaterThanOrEqual(3);
    expect(row.admins.map((a: { email: string }) => a.email)).toContain('ana@werft.test');
    expect(JSON.stringify(o.data)).not.toContain('Messe');
    // delegated console rights can tighten a workspace without being its admin
    const r = await as(ben.cookie).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: row.policiesVersion, policies: { webhooks: false } });
    expect(r.status).toBe(200);
    expect((await as(ben.cookie).get('/api/admin/users')).status).toBe(403);
    // recorded
    const log = (await as(admin).get('/api/admin/audit')).data.items.map((e: { action: string }) => e.action);
    expect(log).toEqual(expect.arrayContaining(['workspace.policies', 'instance.policies', 'user.admin']));
  });
});
