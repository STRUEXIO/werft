import { beforeAll, expect, it } from 'vitest';
import { PROJECT_TOOLS, TOOL_REGISTRY, toolVisible } from '@werft/domain';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * W1 (ADR 0070): Tool registration – a rule for who sees a tool; preview when switching on calculates the same
 * rule; switching on/hiding is in progress.
 */
it('every tool is registered; line sees everything, guests never enter', () => {
  expect(Object.keys(TOOL_REGISTRY).sort()).toEqual([...PROJECT_TOOLS].sort());
  const lead = { lead: true, guest: false, stage: 'edit', material: true } as const;
  const guest = { lead: false, guest: true, stage: 'edit', material: true } as const;
  for (const x of PROJECT_TOOLS) expect(toolVisible(x, lead)).toBe(true);
  expect(toolVisible('intake', guest)).toBe(false);
  expect(toolVisible('docs', { ...guest, material: false })).toBe(false);
  expect(toolVisible('overview', { ...guest, material: false })).toBe(true);
  expect(toolVisible('intake', { lead: false, guest: false, stage: 'execute', material: true })).toBe(false);
});

dbDescribe('Tools (W1)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let cleo: User;
  let gast: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const memberVersion = async (u: User) => (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members.find((m: { userId: string }) => m.userId === u.id).version as number;
  const tools = async (u: User) => (await as(u).get(`/api/projects/${pid}`)).data as { tools: string[]; order: string[]; home: string };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, admin, ws, 'cleo@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Werkzeugprobe' })).data.id;
    for (const u of [ben, cleo]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    // Cleo: Member with material access disabled
    await as(ana).patch(`/api/projects/${pid}/members/${cleo.id}`, { opId: op(), expectedVersion: await memberVersion(cleo), patch: { profile: { access: 'edit', onlyAssigned: false, ownCreated: false, material: false } } });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'comment', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gerd Gast', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('Preview before switching on: who sees it, who does not – only the line, purely reading', async () => {
    const docs = (await as(ana).get(`/api/projects/${pid}/tools/docs/audience`)).data;
    expect(docs).toMatchObject({ tool: 'docs', audience: 'material', sensitive: false, sees: { leads: 1, members: 1, guests: 1, linkGuests: 0 }, hidden: { members: 1, guests: 0 }, hiddenNames: ['cleo'] });
    const intake = (await as(ana).get(`/api/projects/${pid}/tools/intake/audience`)).data;
    expect(intake).toMatchObject({ audience: 'editors', sensitive: true, sees: { leads: 1, members: 2, guests: 0 }, hidden: { guests: 1 }, hiddenNames: ['Gerd Gast'] });
    expect((await as(ben).get(`/api/projects/${pid}/tools/docs/audience`)).status).toBe(403);
    expect((await as(ana).get(`/api/projects/${pid}/tools/kalender/audience`)).status).toBe(404);
    expect((await as(ana).get(`/api/projects/${pid}`)).data.tools).toEqual([]); // Not connected
  });

  it('Snapshot follows the same rule: no empty rider at “material off”, entrance never for guests', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'docs', 'files', 'talk', 'intake'], home: 'docs' } });
    expect((await tools(ana)).tools).toEqual(['overview', 'docs', 'files', 'talk', 'intake']);
    expect((await tools(ben)).tools).toEqual(['overview', 'docs', 'files', 'talk', 'intake']);
    const c = await tools(cleo);
    expect(c.tools).toEqual(['overview', 'intake']);
    expect(c.home).toBe('tasks'); // Home “Notes” are not available for them
    expect(c.order).toEqual(expect.not.arrayContaining(['docs', 'files', 'talk']));
    const g = await tools(gast);
    expect(g.tools).toEqual(['overview', 'docs', 'files', 'talk']);
    expect(g.home).toBe('docs');
    // Preview and Snapshot are in agreement
    for (const tool of ['docs', 'intake'] as const) {
      const a = (await as(ana).get(`/api/projects/${pid}/tools/${tool}/audience`)).data;
      expect(a.sees.leads + a.sees.members + a.sees.guests + a.sees.linkGuests).toBe(
        (await Promise.all([ana, ben, cleo, gast].map(tools))).filter((x) => x.tools.includes(tool)).length,
      );
    }
  });

  it('Then, the boots and the boots are closed.', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'docs', 'files', 'intake'] } });
    const act = (await as(ana).get(`/api/projects/${pid}/activity?limit=20`)).data.items as { meta: { action?: string; name?: string } }[];
    expect(act.map((x) => `${x.meta.action}:${x.meta.name}`)).toEqual(expect.arrayContaining(['tool-off:talk', 'tool-on:overview']));
  });

  it('delegates only tool settings to unrestricted members and supports immediate revocation', async () => {
    const path = `/api/projects/${pid}`;
    const grant = async (target: User, manageTools: boolean, actor = ana) =>
      as(actor).patch(`${path}/members/${target.id}`, { opId: op(), expectedVersion: await memberVersion(target), patch: { manageTools } });
    const change = async (patch: object) => as(ben).patch(path, {
      opId: op(), expectedVersion: (await as(ana).get(path)).data.version, patch,
    });
    expect((await grant(ben, true, ben)).status).toBe(403);
    expect((await grant(cleo, true)).status).toBe(422);
    expect((await grant(gast, true)).status).toBe(422);
    expect((await change({ tools: [] })).status).toBe(403);
    expect((await grant(ben, true)).data).toMatchObject({ role: 'member', manageTools: true });
    const audience = await as(ben).get(path + '/tools/docs/audience');
    expect(audience.data.hiddenNames).toEqual([]);
    expect((await change({ tools: ['files'], home: 'files' })).status).toBe(200);
    expect((await change({ order: ['files','tasks'] })).status).toBe(200);
    for (const patch of [{ name: 'Changed', tools: [] }, { archived: true }, { tools: [], sharing: 'off' }]) {
      expect((await change(patch)).status).toBe(403);
    }
    expect((await grant(ben, false)).status).toBe(200);
    expect((await change({ tools: [] })).status).toBe(403);
    expect((await grant(ben, true)).status).toBe(200);
    const limited = await as(ana).patch(`${path}/members/${ben.id}`, { opId: op(), expectedVersion: await memberVersion(ben),
      patch: { profile: { access: 'edit', onlyAssigned: false, ownCreated: false, material: false } } });
    expect(limited.status).toBe(200);
    expect(limited.data.manageTools).toBeFalsy();
    expect((await as(ben).get(path + '/tools/docs/audience')).status).toBe(403);
  });
});
