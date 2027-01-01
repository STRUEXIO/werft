import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { eq } from 'drizzle-orm';
import { identityProviderInput } from '@werft/contracts';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { db, schema } from '../src/platform/db/index.js';
import { unseal } from '../src/modules/administration/vault.js';

it('Providers only accept HTTPS issuers without access data or queries', () => {
  const base = { id: randomUUID(), opId: op(), expectedVersion: 0, label: 'Firma', issuer: 'https://idp.example/realm', clientId: 'werft', clientSecret: 'secret', workspaceId: null, enabled: true };
  expect(identityProviderInput.safeParse(base).success).toBe(true);
  for (const issuer of ['http://idp.example', 'https://user:pass@idp.example', 'https://idp.example?x=1', 'https://idp.example/#x'])
    expect(identityProviderInput.safeParse({ ...base, issuer }).success).toBe(false);
});

dbDescribe('Configurable sign-in providers and true OIDC verification', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, member: { id: string; cookie: string };
  const id = randomUUID(), key = `oidc-${id}`, issuer = 'https://identity.example.test';
  const base = { id, opId: op(), expectedVersion: 0, label: 'Mit Firma anmelden', issuer, clientId: 'werft-test', clientSecret: 'super-secret-client', workspaceId: null as string | null, enabled: true };
  let signingKey: CryptoKey, jwk: object;
  let nonce = '', subject = 'person-1', email = 'member@werft.test', invalidNonce = false, invalidAudience = false, verified = true;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, admin, ws, email);
    base.workspaceId = ws;
    const pair = await generateKeyPair('RS256'); signingKey = pair.privateKey;
    jwk = { ...await exportJWK(pair.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, id_token_signing_alg_values_supported: ['RS256'], response_types_supported: ['code'], subject_types_supported: ['public'] });
      if (url.endsWith('/jwks')) return Response.json({ keys: [jwk] });
      if (url.endsWith('/token')) {
        const body = new URLSearchParams(String(init?.body ?? ''));
        expect(body.get('code_verifier')).toBeTruthy();
        const token = await new SignJWT({ email, ...(verified ? { email_verified: true } : {}), name: 'Firmenperson', nonce: invalidNonce ? 'wrong' : nonce })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer(issuer).setAudience(invalidAudience ? 'wrong' : base.clientId)
          .setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(signingKey);
        return Response.json({ access_token: 'sensitive-access-token', token_type: 'Bearer', expires_in: 300, id_token: token });
      }
      throw new Error(`Unerwartete Testanfrage: ${url}`);
    }));
  });
  afterAll(() => vi.unstubAllGlobals());
  async function start(link = false, cookie = member.cookie) {
    const r = await client(app, link ? cookie : undefined).post(link ? '/api/auth/link-social' : '/api/auth/sign-in/social', { provider: key, callbackURL: '/', errorCallbackURL: '/anmelden?providerError=1' });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const u = new URL(r.data.url); nonce = u.searchParams.get('nonce')!;
    expect(nonce).toBeTruthy(); expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    return { path: `/api/auth/callback/${key}?code=valid-code&state=${u.searchParams.get('state')}`, cookie: `${link ? cookie + '; ' : ''}${cookieFrom(r.res)}` };
  }
  async function finish(flow: Awaited<ReturnType<typeof start>>) { return app.request(flow.path, { headers: { cookie: flow.cookie } }); }
  it('Configure only instance admins; answers and operations do not contain secrets', async () => {
    expect((await client(app, member.cookie).put('/api/admin/identity-providers', base)).status).toBe(403);
    expect((await client(app, admin).put('/api/admin/identity-providers', base)).status).toBe(200);
    expect((await client(app, admin).put('/api/admin/identity-providers', base)).data.version).toBe(1);
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...base, opId: op() })).status).toBe(409);
    const config = await client(app).get('/api/config');
    expect(config.data.loginProviders).toEqual([{ id: key, label: base.label, protocol: 'oidc' }]);
    const all = await client(app, admin).get('/api/admin/identity-providers');
    expect(JSON.stringify(all.data)).not.toContain(base.clientSecret);
    expect(JSON.stringify(config.data)).not.toContain(issuer);
    const [stored] = await db.select().from(schema.identityProvider);
    expect(stored!.secret).not.toContain(base.clientSecret);
    expect(unseal(stored!.secret)).toEqual({ owner: id, value: base.clientSecret });
    const operations = await db.select().from(schema.operation).where(eq(schema.operation.kind, 'identity.update'));
    expect(JSON.stringify(operations)).not.toContain(base.clientSecret);
  });
  it('same verified email does not automatically link accounts', async () => {
    const result = await finish(await start());
    expect(result.headers.get('location')).toContain('error=');
    expect((await db.select().from(schema.account).where(eq(schema.account.providerId, key)))).toHaveLength(0);
  });
  it('explicitly linked and then logged in with signed ID token', async () => {
    verified = false; // As with Entra: explicit linking without email_verified claim.
    const result = await finish(await start(true));
    expect(result.headers.get('location')).toBe('/');
    const [account] = await db.select().from(schema.account).where(eq(schema.account.providerId, key));
    expect(account!.userId).toBe(member.id);
    const detail = await client(app, admin).get('/api/admin/users/' + member.id + '/details');
    expect(detail.data.eligibleProviders).toEqual([{ label: base.label, protocol: 'oidc' }]);
    expect(account!.accessToken).not.toBe('sensitive-access-token');
    const login = await finish(await start());
    expect(login.headers.get('location')).toBe('/');
    expect((await client(app, cookieFrom(login)).get('/api/me')).data.user.id).toBe(member.id);
  });
  it('ends two provider sessions, preserves local sign-in and deduplicates a logout delivery', async () => {
    const publicFetch = await import('../src/platform/fetchPublic.js');
    const mock = vi.spyOn(publicFetch, 'fetchPublic').mockImplementation(async url => ({
      url, status: 200, contentType: 'application/json', body: JSON.stringify(await (await fetch(url)).json()),
    }));
    try {
      const sessions = [cookieFrom(await finish(await start())), cookieFrom(await finish(await start()))];
      const deliver = async (extra: object = {}) => {
        const token = await new SignJWT({ events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...extra })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer(issuer).setAudience(base.clientId)
          .setSubject(subject).setIssuedAt().setJti('logout-one').sign(signingKey);
        return app.request('/api/oidc/' + id + '/logout', { method: 'POST', body: new URLSearchParams({ logout_token: token }) });
      };
      expect((await deliver({ nonce: 'not-logout' })).status).toBe(400);
      for (const cookie of sessions) expect((await client(app, cookie).get('/api/me')).status).toBe(200);
      expect((await deliver()).status).toBe(200);
      for (const cookie of sessions) expect((await client(app, cookie).get('/api/me')).status).toBe(401);
      const later = cookieFrom(await finish(await start()));
      expect((await deliver()).status).toBe(200);
      for (const cookie of [later, member.cookie, admin]) expect((await client(app, cookie).get('/api/me')).status).toBe(200);
    } finally { mock.mockRestore(); }
  });
  it('rejects false nonce, audience, missing state cookie and repeated callbacks', async () => {
    invalidNonce = true;
    expect((await finish(await start())).headers.get('location')).toContain('error='); invalidNonce = false;
    invalidAudience = true;
    expect((await finish(await start())).headers.get('location')).toContain('error='); invalidAudience = false;
    const flow = await start();
    expect((await app.request(flow.path)).headers.get('location')).toContain('error=');
    const once = await start(); await finish(once);
    expect((await finish(once)).headers.get('location')).toContain('error=');
  });
  it('multiple providers remain independent; foreign members may not link workspace providers', async () => {
    const otherId = randomUUID();
    const other = { ...base, id: otherId, opId: op(), label: 'Zweiter Anbieter', workspaceId: null };
    expect((await client(app, admin).put('/api/admin/identity-providers', other)).status).toBe(200);
    expect((await client(app).get('/api/config')).data.loginProviders).toHaveLength(2);
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...other, opId: op(), expectedVersion: 1, enabled: false })).status).toBe(200);
    const foreignWs = (await client(app, admin).post('/api/workspaces', { opId: op(), name: 'Andere Firma' })).data.workspace.id;
    const foreign = await inviteNewUser(app, admin, foreignWs, 'foreign@werft.test');
    email = 'foreign@werft.test'; subject = 'foreign-subject';
    expect((await finish(await start(true, foreign.cookie))).headers.get('location')).toContain('error');
    expect(await db.select().from(schema.account).where(eq(schema.account.accountId, subject))).toHaveLength(0);
    email = 'member@werft.test'; subject = 'person-1';
  });
  it('no open registration or third-party workspace; blocking affects ongoing callback', async () => {
    subject = 'unknown'; email = 'unknown@werft.test';
    expect((await finish(await start())).headers.get('location')).toContain('error=');
    expect(await db.select().from(schema.user).where(eq(schema.user.email, email))).toHaveLength(0);
    subject = 'person-1'; email = 'member@werft.test';
    await db.update(schema.workspaceMember).set({ suspended: true }).where(eq(schema.workspaceMember.userId, member.id));
    expect((await client(app, member.cookie).get('/api/me/identity-providers')).data.items).toEqual([]);
    const denied = await finish(await start());
    expect(cookieFrom(denied)).not.toContain('session_token');
    await db.update(schema.workspaceMember).set({ suspended: false }).where(eq(schema.workspaceMember.userId, member.id));
    const flow = await start();
    const { clientSecret: _, ...withoutSecret } = base;
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...withoutSecret, opId: op(), expectedVersion: 1, enabled: false })).status).toBe(200);
    expect((await finish(flow)).headers.get('location')).toBe('/anmelden?providerError=1');
    expect((await client(app).get('/api/config')).data.loginProviders).toEqual([]);
    const detail = await client(app, admin).get('/api/admin/users/' + member.id + '/details');
    expect(detail.data.eligibleProviders).toEqual([]);
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...withoutSecret, opId: op(), expectedVersion: 2, issuer: 'https://replacement.example' })).status).toBe(422);
    // Even after cascaded deletion of a workspace, the old external identity must not be rebounded.
    await db.delete(schema.identityProvider).where(eq(schema.identityProvider.id, id));
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...base, opId: op(), issuer: 'https://replacement.example' })).status).toBe(422);
  });
});
