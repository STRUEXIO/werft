import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Location of the project (ADR 0350)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    ana = await inviteNewUser(app, setup.cookie, ws, 'bau@werft.test');
  });

  it('Construction template creates the place as a “construction site”; address and approach supplement; link shows it', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T70/install`, { opId: op(), name: 'Neubau Lindenstraße', anchors: {}, roles: {}, modules: [] })).data.id;
    const p = (await c().get(`/api/projects/${pid}`)).data;
    const project = p.project ?? p;
    expect(project.site).toEqual({ label: 'Baustelle', address: '', note: '' });
    const site = { label: 'Baustelle', address: 'Lindenstraße 12, 69412 Eberbach', note: 'Zufahrt über den Hof' };
    const u = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: project.version, patch: { site } });
    expect(u.status, JSON.stringify(u.data)).toBe(200);
    expect((u.data.project ?? u.data).site).toEqual(site);
    const bad = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (u.data.project ?? u.data).version, patch: { site: { label: '', address: 'x', note: '' } } });
    expect(bad.status).toBe(400);

    const sid = (await c().post(`/api/projects/${pid}/runsheets`, { opId: op(), title: 'Richtfest', day: '2027-05-07', start: '14:00' })).data.id;
    const s = await c().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'runsheet', targetId: sid });
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const token = s.data.url.split('/').pop();
    const view = (await (await app.request(`/api/s/${token}`)).json()) as { runsheet: { site: unknown } };
    expect(view.runsheet.site).toEqual(site);

    const none = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (u.data.project ?? u.data).version, patch: { site: null } });
    expect((none.data.project ?? none.data).site).toBeNull();
  });

  it('General submission has no place', async () => {
    const pid = (await c().post(`/api/workspaces/${ws}/blueprints/T37/install`, { opId: op(), name: 'Release 2', anchors: {}, roles: {}, modules: [] })).data.id;
    const p = (await c().get(`/api/projects/${pid}`)).data;
    expect((p.project ?? p).site).toBeNull();
  });
});
