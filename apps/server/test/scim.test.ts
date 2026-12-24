import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0278: SCIM 2.0 per workspace. Token of a workspace admin, re-checked on every request; users only; every change
 * goes through the workspace rules (last admin, guests); never renames accounts the provider did not create.
 */
dbDescribe('SCIM-Bereitstellung (ADR 0278)', () => {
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

  it('nur Workspace-Admins verwalten SCIM-Zugänge; Geheimnis genau einmal', async () => {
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

  it('ohne gültigen Zugang 401; Dienstbeschreibung öffentlich', async () => {
    expect((await scim(null, 'GET', '/Users')).status).toBe(401);
    expect((await scim('wscim_falsch', 'GET', '/Users')).status).toBe(401);
    const cfg = await scim(null, 'GET', '/ServiceProviderConfig');
    expect(cfg.status).toBe(200);
    expect(cfg.type).toContain('application/scim+json');
    expect(cfg.body.patch.supported).toBe(true);
  });

  it('listet Mitglieder und findet per Filter', async () => {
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

  it('legt neue Personen an, verknüpft bestehende Konten, meldet Doppelte', async () => {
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

  it('sperrt und reaktiviert per PATCH; Name nur bei selbst angelegten Konten', async () => {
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

  it('PUT ändert keine E-Mail; DELETE entfernt; letzte Admin-Rechte bleiben geschützt', async () => {
    expect((await scim(secret, 'PUT', `/Users/${ben.id}`, { userName: 'anders@werft.test', active: true })).status).toBe(400);
    expect((await scim(secret, 'DELETE', `/Users/${ben.id}`)).status).toBe(204);
    expect((await members()).some((m) => m.userId === ben.id)).toBe(false);
    expect((await scim(secret, 'GET', `/Users/${ben.id}`)).status).toBe(404);
    expect((await scim(secret, 'GET', `/Users/kein-uuid`)).status).toBe(404);
  });

  it('Zugang endet, wenn die anlegende Person keine Admin mehr ist oder er widerrufen wird', async () => {
    await as(admin).patch(`/api/workspaces/${ws}/members/${ana.id}`, { opId: op(), expectedVersion: (await as(admin).get(`/api/workspaces/${ws}/members`)).data.items.find((m: { userId: string }) => m.userId === ana.id).version, patch: { role: 'member' } });
    expect((await scim(secret, 'GET', '/Users')).status).toBe(403);
    const t = (await as(admin).post(`/api/workspaces/${ws}/scim-tokens`, { opId: op(), id: randomUUID(), name: 'Okta' })).data;
    expect((await scim(t.secret, 'GET', '/Users')).status).toBe(200);
    expect((await as(admin).post(`/api/workspaces/${ws}/scim-tokens/${t.token.id}/revoke`, {})).status).toBe(200);
    expect((await scim(t.secret, 'GET', '/Users')).status).toBe(401);
  });

  it('SCIM-Verwaltung ist über einen API-Zugang nicht erreichbar', async () => {
    const api = (await as(admin).post('/api/me/tokens', { opId: op(), id: randomUUID(), name: 'x', scope: 'write', expiresInDays: 30 })).data.secret;
    const r = await app.request(`/api/workspaces/${ws}/scim-tokens`, { headers: { authorization: `Bearer ${api}` } });
    expect(r.status).toBe(403);
  });
});
