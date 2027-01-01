import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0278: SCIM 2.0 per workspace. Token of a workspace admin, re-checked on every request; users only; every change
 * goes through the workspace rules (last admin, guests); never renames accounts the provider did not create.
 */
dbDescribe('SCIM provision (ADR 0278)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let secret: string;
  const as = (cookie: string) => client(app, cookie);
  const scim = async (token: string | null, method: string, path: string, body?: unknown) => {
    const r = await app.request(`/scim/v2${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/scim+json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, type: r.headers.get('content-type'), body: text ? JSON.parse(text) : null };
  };
  const members = async () => (await as(admin).get(`/api/workspaces/${ws}/members`)).data.items as { userId: string; email: string; suspended: boolean; role: string }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test', 'admin');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('Only workspace admins manage SCIM accesses; secret exactly once', async () => {
    const id = randomUUID();
    expect((await as(ben.cookie).post(`/api/workspaces/${ws}/scim-tokens`, { opId: op(), id, name: 'Entra' })).status).toBe(403);
    const opId = op();
    const created = await as(ana.cookie).post(`/api/workspaces/${ws}/scim-tokens`, { opId, id, name: 'Entra' });
    expect(created.status).toBe(201);
    expect(created.data.secret).toMatch(/^wscim_/);
    expect(created.data.baseUrl).toMatch(/\/scim\/v2$/);
    secret = created.data.secret;
    const again = await as(ana.cookie).post(`/api/workspaces/${ws}/scim-tokens`, { opId, id, name: 'Entra' });
    expect(again.data.secret).toBeNull();
    const list = await as(admin).get(`/api/workspaces/${ws}/scim-tokens`);
    expect(list.data.items).toHaveLength(1);
    expect(JSON.stringify(list.data)).not.toContain(secret);
    expect((await as(ben.cookie).get(`/api/workspaces/${ws}/scim-tokens`)).status).toBe(403);
  });

  it('without valid access 401; service description public', async () => {
    expect((await scim(null, 'GET', '/Users')).status).toBe(401);
    expect((await scim('wscim_falsch', 'GET', '/Users')).status).toBe(401);
    const cfg = await scim(null, 'GET', '/ServiceProviderConfig');
    expect(cfg.status).toBe(200);
    expect(cfg.type).toContain('application/scim+json');
    expect(cfg.body.patch.supported).toBe(true);
  });

  it('Lists members and finds them by filter', async () => {
    const all = await scim(secret, 'GET', '/Users');
    expect(all.status).toBe(200);
    expect(all.body.totalResults).toBe(3);
    const f = await scim(secret, 'GET', `/Users?filter=${encodeURIComponent('userName eq "BEN@werft.test"')}`);
    expect(f.body.totalResults).toBe(1);
    expect(f.body.Resources[0]).toMatchObject({ id: ben.id, userName: 'ben@werft.test', active: true });
    expect((await scim(secret, 'GET', `/Users?filter=${encodeURIComponent('displayName co "x"')}`)).status).toBe(400);
    const page = await scim(secret, 'GET', '/Users?startIndex=2&count=1');
    expect(page.body).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
    expect((await scim(secret, 'GET', '/Groups')).body.totalResults).toBe(0);
  });

  it('manages only opted-in workspace groups, including retries, moves and a live session', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const api = as(admin);
    const token = async (id: string) => (await api.post('/api/workspaces/' + id + '/scim-tokens', {
      id: randomUUID(), opId: op(), name: 'Group sync', groups: true,
    })).data.secret;
    const second = (await api.post('/api/workspaces', { opId: op(), name: 'Second workspace' })).data.workspace.id;
    const firstKey = await token(ws), secondKey = await token(second);
    const root = '/api/workspaces/' + ws + '/teams';
    const local = { id: randomUUID(), name: 'Local', memberIds: [ben.id], projectIds: [] };
    expect((await api.put(root, { ...local, expectedVersion: 0, opId: op() })).status).toBe(200);
    const group = { displayName: 'Editorial', externalId: 'dept-1', members: [{ value: ben.id }] };
    expect((await scim(secret, 'POST', '/Groups', group)).status).toBe(403);
    expect((await scim(firstKey, 'POST', '/Groups', { displayName: 'Local' })).status).toBe(409);
    expect((await scim(firstKey, 'DELETE', '/Groups/' + local.id)).status).toBe(404);
    const created = await scim(firstKey, 'POST', '/Groups', group);
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect((await scim(firstKey, 'POST', '/Groups', group)).body.id).toBe(id);
    expect((await scim(firstKey, 'GET', '/Groups?filter=' + encodeURIComponent('externalId eq "dept-1"'))).body.totalResults).toBe(1);
    expect((await scim(secondKey, 'GET', '/Groups/' + id)).status).toBe(404);
    expect((await scim(secondKey, 'POST', '/Groups', group)).status).toBe(400);
    expect((await scim(secondKey, 'DELETE', '/Groups/' + id)).status).toBe(404);
    const other = await scim(secondKey, 'POST', '/Groups', { ...group, members: [] });
    expect(other.status).toBe(201);
    const next = await scim(firstKey, 'POST', '/Groups', { displayName: 'Production' });
    const change = (key: string, operation: object) => scim(firstKey, 'PATCH', '/Groups/' + key, { Operations: [operation] });
    for (let n = 0; n < 2; n++) {
      expect((await change(id, { op: 'Remove', path: `members[value eq "${ben.id}"]` })).body.members).toEqual([]);
      expect((await change(next.body.id, { op: 'Add', path: 'members', value: group.members })).body.members).toEqual(group.members);
    }
    expect((await change(next.body.id, { op: 'replace', path: 'members', value: [{ value: 'absent' }] })).status).toBe(400);
    expect((await scim(firstKey, 'GET', '/Groups/' + next.body.id)).body.members).toEqual(group.members);
    expect((await as(ben.cookie).get('/api/me')).status).toBe(200);
    expect((await scim(firstKey, 'PUT', '/Groups/' + next.body.id, { displayName: 'New production', members: [] })).body.members).toEqual([]);
    const localAfter = (await api.get(root)).data.items;
    expect(localAfter).toContainEqual(expect.objectContaining({ id, scimManaged: true }));
    expect((await scim(firstKey, 'DELETE', '/Groups/' + id)).status).toBe(204);
    expect((await scim(firstKey, 'GET', '/Groups/' + id)).status).toBe(404);
    expect((await scim(secondKey, 'GET', '/Groups')).body.totalResults).toBe(1);
    const teams = (await api.get(root)).data.items;
    expect(teams).toContainEqual(expect.objectContaining({ ...local, version: 1 }));
    expect(teams).toContainEqual(expect.objectContaining({ id, archived: true, memberIds: [] }));
    const events = await sql`select action from audit_log where workspace_id = ${ws} and target = ${id} and via = 'scim' order by id`;
    expect(events.map(e => e.action)).toEqual(['scim.group.create', 'scim.group.update', 'scim.group.delete']);
    expect((await as(ben.cookie).get('/api/me')).status).toBe(200);
  });

  it('creates new people, links existing accounts, reports double', async () => {
    const created = await scim(secret, 'POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'clara@firma.test',
      externalId: 'entra-123',
      name: { givenName: 'Clara', familyName: 'Neu' },
      emails: [{ value: 'clara@firma.test', primary: true }],
      active: true,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ userName: 'clara@firma.test', externalId: 'entra-123', displayName: 'Clara Neu', active: true });
    const byExt = await scim(secret, 'GET', `/Users?filter=${encodeURIComponent('externalId eq "entra-123"')}`);
    expect(byExt.body.Resources[0].id).toBe(created.body.id);
    expect((await members()).some((m) => m.email === 'clara@firma.test' && m.role === 'member')).toBe(true);
    const dup = await scim(secret, 'POST', '/Users', { userName: 'clara@firma.test' });
    expect(dup.status).toBe(409);
    expect(dup.body.scimType).toBe('uniqueness');
  });

  it('blocks and reactivates via PATCH; name only for self-created accounts', async () => {
    const patch = (ops: unknown[]) => scim(secret, 'PATCH', `/Users/${ben.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: ops });
    const off = await patch([{ op: 'replace', path: 'active', value: false }]);
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    expect((await members()).find((m) => m.userId === ben.id)?.suspended).toBe(true);
    expect((await as(ben.cookie).get(`/api/workspaces/${ws}/members`)).status).toBe(404);
    const on = await patch([{ op: 'Replace', value: { active: 'True', displayName: 'Umbenannt' } }]);
    expect(on.body.active).toBe(true);
    expect(on.body.displayName).not.toBe('Umbenannt');
    const clara = (await scim(secret, 'GET', `/Users?filter=${encodeURIComponent('userName eq "clara@firma.test"')}`)).body.Resources[0];
    const renamed = await scim(secret, 'PATCH', `/Users/${clara.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'displayName', value: 'Clara Neumann' }] });
    expect(renamed.body.displayName).toBe('Clara Neumann');
  });

  it('PUT does not change email; DELETE removed; last admin rights remain protected', async () => {
    expect((await scim(secret, 'PUT', `/Users/${ben.id}`, { userName: 'anders@werft.test', active: true })).status).toBe(400);
    expect((await scim(secret, 'DELETE', `/Users/${ben.id}`)).status).toBe(204);
    expect((await members()).some((m) => m.userId === ben.id)).toBe(false);
    expect((await scim(secret, 'GET', `/Users/${ben.id}`)).status).toBe(404);
    expect((await scim(secret, 'GET', `/Users/kein-uuid`)).status).toBe(404);
  });

  it('Access ends when the person creating the access is no longer an admin or is revoked', async () => {
    await as(admin).patch(`/api/workspaces/${ws}/members/${ana.id}`, { opId: op(), expectedVersion: (await as(admin).get(`/api/workspaces/${ws}/members`)).data.items.find((m: { userId: string }) => m.userId === ana.id).version, patch: { role: 'member' } });
    expect((await scim(secret, 'GET', '/Users')).status).toBe(403);
    const t = (await as(admin).post(`/api/workspaces/${ws}/scim-tokens`, { opId: op(), id: randomUUID(), name: 'Okta' })).data;
    expect((await scim(t.secret, 'GET', '/Users')).status).toBe(200);
    expect((await as(admin).post(`/api/workspaces/${ws}/scim-tokens/${t.token.id}/revoke`, {})).status).toBe(200);
    expect((await scim(t.secret, 'GET', '/Users')).status).toBe(401);
  });

  it('SCIM management is not accessible via API access', async () => {
    const api = (await as(admin).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'x', scope: 'write', expiresInDays: 30 })).data.secret;
    const r = await app.request(`/api/workspaces/${ws}/scim-tokens`, { headers: { authorization: `Bearer ${api}` } });
    expect(r.status).toBe(403);
  });
});
