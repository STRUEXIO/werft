import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** Guest pages follow the design: color and logos of the project (with inheritance), without names or IDs */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
dbDescribe('Design of guest sites', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, ws: string, pid: string;
  const as = () => client(app, cookie);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const s = await setupInstance(app); cookie = s.cookie; ws = s.workspaceId;
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Gestaltetes Projekt' })).data.id;
  });
  it('without own design: Werft color, no logo; work group logo is inherited', async () => {
    const t = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geteilt' })).data;
    const l = (await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: t.id })).data;
    const path = `/api${new URL(l.url).pathname}`;
    expect((await client(app).get(path)).data.brand).toEqual({ color: '#c2410c', logo: null, logoDark: null });
    expect((await as().put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 0, branding: { color: '#1d4ed8', logo: PNG, teamId: null } })).status).toBe(200);
    expect((await client(app).get(path)).data.brand).toEqual({ color: '#1d4ed8', logo: PNG, logoDark: null });
  });
  it('Project color and logo on release link and project link', async () => {
    expect((await as().put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 0, branding: { color: '#0f766e', logo: null, logoDark: PNG, teamId: null } })).status).toBe(200);
    const t = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zweite' })).data;
    const l = (await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: t.id })).data;
    const view = (await client(app).get(`/api${new URL(l.url).pathname}`)).data;
    expect(view.brand).toEqual({ color: '#0f766e', logo: PNG, logoDark: PNG });
    const pl = (await as().post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view', label: 'Gäste' })).data;
    const prev = (await client(app).get(`/api/pl/${pl.url.split('/l/')[1]}`)).data;
    expect(prev.brand).toEqual({ color: '#0f766e', logo: PNG, logoDark: PNG });
    expect(JSON.stringify(prev.brand)).not.toContain(ws);
  });
});
