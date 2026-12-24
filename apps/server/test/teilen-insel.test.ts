import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Project Island W09/W13: Preview “This is how this person sees the project” BEFORE the invitation (planned
 * scope, same bill as a real guest, only read, only project management) and “Your next steps” (own open tasks,
 * approvals that are waiting for me – only visible).
 */
dbDescribe('Project sharing: planned preview and next steps (W09/W13)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gina: User;
  let pid: string;
  let open: string;
  let intern: string;
  let task: string;
  let hidden: string;
  const as = (u: User) => client(app, u.cookie);
  const preview = (u: User, path: string, scope: string, method = 'GET') => app.request(path, { method, headers: { cookie: u.cookie, 'x-werft-als': scope, origin: 'http://localhost:3999', 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify({ opId: op(), title: 'x' }) }) });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Agentur' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    open = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Gestaltung' })).data.id;
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Kalkulation' })).data;
    intern = a.id;
    await as(ana).patch(`/api/areas/${intern}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const lo = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Entwürfe', areaId: open })).data.id;
    const li = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Preise', areaId: intern })).data.id;
    task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Logo prüfen', listId: lo })).data.id;
    hidden = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Marge rechnen', listId: li })).data.id;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const token = g.acceptUrl.split('/').pop();
    const acc = await client(app).post(`/api/invitations/${token}/accept`, { name: 'Gina Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('planned preview “whole project”: rights of a guest, area hidden only for the team, only read', async () => {
    const scope = '~scope:comment:1:';
    const p = await (await preview(ana, `/api/projects/${pid}`, scope)).json();
    expect(p).toMatchObject({ role: 'guest', preview: true, guest: { access: 'comment', wholeProject: true } });
    expect((await preview(ana, `/api/tasks/${task}`, scope)).status).toBe(200);
    expect((await preview(ana, `/api/tasks/${hidden}`, scope)).status).toBe(404);
    expect((await preview(ana, `/api/projects/${pid}/tasks`, scope, 'POST')).status).toBe(403);
  });

  it('planned preview “Area”: only the selected area; invalid planning = unknown', async () => {
    expect((await preview(ana, `/api/tasks/${task}`, `~scope:view:0:${open}`)).status).toBe(200);
    expect((await preview(ana, `/api/tasks/${task}`, `~scope:view:0:${randomUUID()}`)).status).toBe(404);
    expect((await preview(ana, `/api/projects/${pid}`, '~scope:view:0:')).status).toBe(404);
    expect((await preview(ana, `/api/projects/${pid}`, '~scope:admin:1:')).status).toBe(404);
  });

  it('only the project management can look at it this way; a member continues to see his own view', async () => {
    const p = await (await preview(ben, `/api/projects/${pid}`, '~scope:view:1:')).json();
    expect(p.role).toBe('member');
    expect(p.preview).toBeUndefined();
  });

  it('next steps: own open tasks and approvals for me – nothing hidden', async () => {
    const t0 = (await as(ana).get(`/api/tasks/${task}`)).data;
    await as(ana).patch(`/api/tasks/${task}/assignees`, { opId: op(), add: [gina.id], remove: [] });
    await as(ana).patch(`/api/tasks/${hidden}/assignees`, { opId: op(), add: [ana.id], remove: [] });
    await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: task, approverId: gina.id });
    const mine = (await as(gina).get(`/api/projects/${pid}/for-me`)).data;
    expect(mine.tasks.map((x: { title: string }) => x.title)).toEqual(['Logo prüfen']);
    expect(mine.approvals.map((x: { title: string }) => x.title)).toEqual(['Logo prüfen']);
    expect(JSON.stringify(mine)).not.toContain('Marge');
    const anas = (await as(ana).get(`/api/projects/${pid}/for-me`)).data;
    expect(anas.tasks.map((x: { title: string }) => x.title)).toEqual(['Marge rechnen']);
    expect(anas.approvals).toHaveLength(0);
    expect(t0.title).toBe('Logo prüfen');
  });

  it('Guest sees rights and duration in the project', async () => {
    const g = (await as(ana).get(`/api/projects/${pid}/guests`)).data.guests[0];
    await as(ana).patch(`/api/projects/${pid}/guests/${gina.id}`, { opId: op(), expectedVersion: g.version, patch: { until: '2099-06-30' } });
    expect((await as(gina).get(`/api/projects/${pid}`)).data.guest).toMatchObject({ access: 'comment', until: '2099-06-30' });
  });
});
