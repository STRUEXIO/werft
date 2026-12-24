import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
dbDescribe('Compact workgroup signnet', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, ws: string, pid: string, member: { cookie: string; id: string };
  const as = () => client(app, cookie);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    ({ cookie, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, cookie, ws, 'mitglied@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Signet bleibt Arbeitsgruppenwert' })).data.id;
  });
  it('saves your own signet versioned and repeatable; logo is preserved, projects do not inherit a signet', async () => {
    const body = { opId: op(), expectedVersion: 0, branding: { color: null, logo: PNG, workspaceIcon: PNG, teamId: null } };
    const saved = await as().put(`/api/appearance/workspace/${ws}`, body);
    expect(saved.status).toBe(200);
    expect(saved.data.branding).toMatchObject({ logo: PNG, workspaceIcon: PNG });
    expect((await as().put(`/api/appearance/workspace/${ws}`, body)).data.version).toBe(saved.data.version);
    expect((await as().put(`/api/appearance/workspace/${ws}`, { ...body, opId: op() })).status).toBe(409);
    const project = (await as().get(`/api/appearance/project/${pid}`)).data;
    expect(project.effective.logo).toBe(PNG);
    expect(project.effective.workspaceIcon).toBeUndefined();
    expect(project.branding.workspaceIcon).toBeUndefined();
  });
  it('retains membership and processing rights', async () => {
    const memberApi = client(app, member.cookie);
    expect((await memberApi.get(`/api/appearance/workspace/${ws}`)).data.branding.workspaceIcon).toBe(PNG);
    const other = (await as().post('/api/workspaces', { opId: op(), name: 'Andere Arbeitsgruppe' })).data.workspace.id;
    expect((await memberApi.get(`/api/appearance/workspace/${other}`)).status).toBe(404);
    expect((await memberApi.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 1, branding: { color: null, logo: null, workspaceIcon: PNG, teamId: null } })).status).toBe(403);
  });
  it('Rejects foreign URLs, false image signatures, and use at other design levels', async () => {
    const body = { opId: op(), expectedVersion: 1, branding: { color: null, logo: null, workspaceIcon: 'https://example.org/logo.png', teamId: null } };
    expect((await as().put(`/api/appearance/workspace/${ws}`, body)).status).toBe(400);
    expect((await as().put(`/api/appearance/workspace/${ws}`, { ...body, opId: op(), branding: { ...body.branding, workspaceIcon: 'data:image/png;base64,bm90LWFuLWltYWdl' } })).status).toBe(400);
    expect((await as().put(`/api/appearance/project/${pid}`, { ...body, opId: op(), expectedVersion: 0, branding: { ...body.branding, workspaceIcon: PNG } })).status).toBe(400);
  });
  it('removes only the signet and gets the existing logo', async () => {
    const saved = await as().put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 1, branding: { color: null, logo: PNG, workspaceIcon: null, teamId: null } });
    expect(saved.status).toBe(200);
    expect(saved.data.branding).toMatchObject({ logo: PNG, workspaceIcon: null });
  });
});
