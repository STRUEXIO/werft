import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Check 0.111 F03: Building blocks bring their tools (T13 “registration by form” → entrance, “space and
 * technology” → resources). Older installations without these tools: repair only on request, without
 * re-creating content.
 */
dbDescribe('Templates: Tools of the building blocks', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('T13 with registration and room/technology: input and resources are switched on; preview calls them', async () => {
    const modules = ['anmeldung', 'raum-technik'];
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/plan`, { modules })).data;
    expect(plan.tools).toEqual(expect.arrayContaining(['intake', 'resources']));
    const pid = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/install`, { opId: op(), name: 'Robotik', anchors: {}, roles: {}, modules })).data.id;
    const tools = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project.tools as string[];
    expect(tools).toEqual(plan.tools);
    expect(new Set(tools).size).toBe(tools.length);
    expect((await as(ana).get(`/api/projects/${pid}/forms`)).status).toBe(200);
  });

  it('Existing project without tools: plan names the missing; repair only by line, contents remain simple', async () => {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/install`, { opId: op(), name: 'Alt', anchors: {}, roles: {}, modules: ['anmeldung', 'raum-technik'] })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    // Re-engine the state of an installation before 0.112: only the basic tools
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'files', 'events', 'people', 'budget'] } });
    const before = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.length;
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    expect(plan.missingTools.sort()).toEqual(['intake', 'resources']);
    expect((await as(ben).post(`/api/projects/${pid}/plan/tools`, { opId: op() })).status).toBe(403);
    const opId = op();
    const r = await as(ana).post(`/api/projects/${pid}/plan/tools`, { opId });
    expect(r.status).toBe(200);
    expect(r.data.missingTools).toEqual([]);
    expect((await as(ana).post(`/api/projects/${pid}/plan/tools`, { opId })).data.missingTools).toEqual([]);
    const tools = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project.tools as string[];
    expect(tools).toEqual(expect.arrayContaining(['intake', 'resources']));
    expect((await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.length).toBe(before);
    expect(((await as(ana).get(`/api/projects/${pid}/forms`)).data.items as unknown[]).length).toBe(1);
  });
});
