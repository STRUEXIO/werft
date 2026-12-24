/*
 * ADR 0279: SAML 2.0 sign-in next to OIDC. Werft is the service provider; each SAML provider (instance administration)
 * has its own entity ID (= metadata address) and assertion consumer service. SP-initiated only (no unsolicited
 * responses): every response must answer a request Werft issued, and that request must belong to this browser flow
 * (RelayState = request ID, compared with the ID the library consumed). Assertions must be signed by a configured
 * certificate; each assertion is accepted once. All state lives in the database (several processes).
 * Like OIDC, SAML never creates accounts: a person links the SAML identity in the profile first – or the account was
 * created by SCIM of the provider's workspace (ADR 0278), then the first sign-in links it by e-mail.
 */
import { audit } from '../../platform/audit.js';
import { clientIp } from '../../platform/request.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from '@node-saml/node-saml';
import { and, eq, gt, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import { config } from '../../app/config.js';
import { auth } from '../../platform/auth.js';
import { db, schema } from '../../platform/db/index.js';
import { hit } from '../../platform/ratelimit.js';
import { issueSignInCode } from '../../platform/signInCode.js';
import { provider } from './repository.js';
import { identityProvider, samlCache } from './schema.js';
import { providerAllows, providerKey, samlEntityId } from './service.js';

type Row = typeof identityProvider.$inferSelect;
const TTL_MS = 10 * 60_000;
const acsUrl = (id: string) => `${config.publicUrl}/saml/${id}/acs`;

/** Database-backed cache; records the request ID it consumed so the caller can bind the response to its RelayState */
function cache(consumed?: { key: string | null }): CacheProvider {
  const now = () => new Date();
  return {
    async saveAsync(key, value) {
      await db.delete(samlCache).where(lt(samlCache.expiresAt, now()));
      await db.insert(samlCache).values({ key: `req:${key}`, value, expiresAt: new Date(Date.now() + TTL_MS) }).onConflictDoNothing();
      return { value, createdAt: Date.now() };
    },
    async getAsync(key) {
      const [r] = await db.select().from(samlCache).where(and(eq(samlCache.key, `req:${key}`), gt(samlCache.expiresAt, now())));
      return r?.value ?? null;
    },
    async removeAsync(key) {
      if (!key) return null;
      const [r] = await db.delete(samlCache).where(eq(samlCache.key, `req:${key}`)).returning();
      return r?.value ?? null;
    },
    async consumeAsync(key) {
      const [r] = await db.delete(samlCache).where(and(eq(samlCache.key, `req:${key}`), gt(samlCache.expiresAt, now()))).returning();
      if (r && consumed) consumed.key = key;
      return r?.value ?? null;
    },
    async saveIfAbsentAsync(key, value, expiresAtMs) {
      const r = await db.insert(samlCache).values({ key: `seen:${key}`, value, expiresAt: new Date(expiresAtMs) }).onConflictDoNothing().returning();
      return r.length > 0;
    },
  };
}

function saml(row: Row, opts: { requestId?: string; consumed?: { key: string | null } } = {}) {
  const entityId = samlEntityId(row.id);
  return new SAML({
    issuer: entityId,
    callbackUrl: acsUrl(row.id),
    entryPoint: row.ssoUrl ?? undefined,
    idpCert: (row.certificate ?? '').split(/(?=-----BEGIN CERTIFICATE-----)/).filter(Boolean),
    idpIssuer: row.issuer,
    audience: entityId,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    rejectReplayedAssertions: true,
    requestIdExpirationPeriodMs: TTL_MS,
    acceptedClockSkewMs: 60_000,
    identifierFormat: null,
    disableRequestedAuthnContext: true,
    cacheProvider: cache(opts.consumed),
    ...(opts.requestId ? { generateUniqueId: () => opts.requestId! } : {}),
  });
}

const safeTarget = (v: string | undefined) => (v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v.slice(0, 500) : '/');

async function enabledSaml(id: string) {
  const row = await provider(id);
  return row?.enabled && row.protocol === 'saml' && row.ssoUrl && row.certificate ? row : null;
}

/** First e-mail the assertion carries (attribute names of Entra, Okta, Google, Keycloak, ADFS) */
function emailOf(p: Profile): string | null {
  const candidates = [
    p.email,
    p.mail,
    p['urn:oid:0.9.2342.19200300.100.1.3'],
    p['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'],
    p['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn'],
    p.nameID,
  ];
  for (const c of candidates) {
    const v = Array.isArray(c) ? c[0] : c;
    if (typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return v.trim().toLowerCase();
  }
  return null;
}

/** Account for this SAML identity: linked before, or created by SCIM of the provider's workspace with the same e-mail */
async function accountFor(row: Row, p: Profile): Promise<string | null> {
  const key = providerKey(row.id, 'saml');
  const [linked] = await db.select({ userId: schema.account.userId }).from(schema.account).where(and(eq(schema.account.providerId, key), eq(schema.account.accountId, p.nameID)));
  if (linked) return linked.userId;
  const email = emailOf(p);
  if (!row.workspaceId || !email) return null;
  const [scim] = await db
    .select({ userId: schema.user.id })
    .from(schema.user)
    .innerJoin(schema.scimIdentity, and(eq(schema.scimIdentity.userId, schema.user.id), eq(schema.scimIdentity.workspaceId, row.workspaceId), eq(schema.scimIdentity.createdAccount, true)))
    .where(eq(schema.user.email, email));
  if (!scim) return null;
  // the account may not already be linked to another identity of this provider
  const [other] = await db.select({ id: schema.account.id }).from(schema.account).where(and(eq(schema.account.providerId, key), eq(schema.account.userId, scim.userId)));
  if (other) return null;
  await link(row, scim.userId, p.nameID);
  return scim.userId;
}

async function link(row: Row, userId: string, nameId: string) {
  const r = await db.insert(schema.account).values({ id: randomUUID(), accountId: nameId, providerId: providerKey(row.id, 'saml'), userId }).onConflictDoNothing().returning();
  if (r.length) await audit(db, { action: 'auth.account.link', actorId: userId, via: 'saml', workspaceId: row.workspaceId, detail: { provider: providerKey(row.id, 'saml') } });
}
/** ADR 0281: rejected SAML answers in the audit log (reason only, never the assertion) */
const rejected = (row: Row | null, ip: string | null, reason: string, nameId?: string) =>
  audit(db, { action: 'auth.sign_in.failed', via: 'saml', ip, workspaceId: row?.workspaceId ?? null, detail: { method: 'saml', provider: row ? providerKey(row.id, 'saml') : null, reason, nameId: nameId ?? null } }).catch(() => {});

export const samlRoutes = new Hono();

/** Metadata for the identity provider (entity ID, ACS, NameID) – public by nature */
samlRoutes.get('/saml/:id/metadata', async (c) => {
  const row = await provider(c.req.param('id'));
  if (!row || row.protocol !== 'saml') return c.notFound();
  return c.body(saml({ ...row, ssoUrl: row.ssoUrl ?? 'https://invalid.example', certificate: row.certificate }).generateServiceProviderMetadata(null, null), 200, {
    'content-type': 'application/samlmetadata+xml; charset=utf-8',
  });
});

async function start(c: { req: { param: (k: string) => string; query: (k: string) => string | undefined; header: (k: string) => string | undefined }; redirect: (url: string) => Response }, mode: 'login' | 'link') {
  const row = await enabledSaml(c.req.param('id'));
  const fail = mode === 'login' ? '/anmelden?providerError=1' : '/?loginMethods=error';
  if (!row) return c.redirect(fail);
  await hit(`saml:${row.id}`, 300, 60_000);
  let userId: string | null = null;
  if (mode === 'link') {
    const s = await auth.api.getSession({ headers: new Headers({ cookie: c.req.header('cookie') ?? '' }) }).catch(() => null);
    if (!s || !(await providerAllows(row, s.user.id))) return c.redirect(fail);
    // same rule as linking OIDC (Better Auth freshAge): a sign-in at most one day old
    if (new Date(s.session.createdAt).getTime() < Date.now() - 24 * 3600_000) return c.redirect('/?loginMethods=reauth');
    userId = s.user.id;
  }
  const requestId = `_${randomBytes(20).toString('hex')}`;
  await db.insert(samlCache).values({ key: `ctx:${requestId}`, value: JSON.stringify({ provider: row.id, mode, userId, target: safeTarget(c.req.query('callbackURL')) }), expiresAt: new Date(Date.now() + TTL_MS) });
  try {
    return c.redirect(await saml(row, { requestId }).getAuthorizeUrlAsync(requestId, {}));
  } catch (e) {
    console.warn('SAML start', row.id, e instanceof Error ? e.message : e);
    return c.redirect(fail);
  }
}
samlRoutes.get('/saml/:id/login', (c) => start(c, 'login'));
samlRoutes.get('/saml/:id/link', (c) => start(c, 'link'));

/** Assertion consumer service (HTTP-POST binding) – no cookies needed; proof is the signed answer to our request */
samlRoutes.post('/saml/:id/acs', async (c) => {
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const relay = typeof body.RelayState === 'string' ? body.RelayState : '';
  const response = typeof body.SAMLResponse === 'string' ? body.SAMLResponse : '';
  if (!/^_[0-9a-f]{40}$/.test(relay) || !response || response.length > 500_000) return c.redirect('/anmelden?providerError=1');
  const [ctxRow] = await db.delete(samlCache).where(and(eq(samlCache.key, `ctx:${relay}`), gt(samlCache.expiresAt, new Date()))).returning();
  const ctx = ctxRow ? (JSON.parse(ctxRow.value) as { provider: string; mode: 'login' | 'link'; userId: string | null; target: string }) : null;
  const fail = ctx?.mode === 'link' ? '/?loginMethods=error' : '/anmelden?providerError=1';
  const row = ctx && ctx.provider === c.req.param('id') ? await enabledSaml(ctx.provider) : null;
  if (!ctx || !row) return c.redirect(fail);
  const ip = clientIp(c.req.raw.headers, (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress);
  const consumed = { key: null as string | null };
  let profile: Profile | null;
  try {
    ({ profile } = await saml(row, { consumed }).validatePostResponseAsync({ SAMLResponse: response }));
  } catch (e) {
    console.warn('SAML response rejected', row.id, e instanceof Error ? e.message : e);
    await rejected(row, ip, 'invalid-response');
    return c.redirect(fail);
  }
  // the answer must belong to exactly the request of this flow
  if (!profile?.nameID || consumed.key !== relay || /:transient$/.test(profile.nameIDFormat ?? '')) {
    await rejected(row, ip, 'not-our-request');
    return c.redirect(fail);
  }
  if (ctx.mode === 'link') {
    const [taken] = await db.select({ userId: schema.account.userId }).from(schema.account).where(and(eq(schema.account.providerId, providerKey(row.id, 'saml')), eq(schema.account.accountId, profile.nameID)));
    if ((taken && taken.userId !== ctx.userId) || !ctx.userId || !(await providerAllows(row, ctx.userId))) return c.redirect(fail);
    // like OIDC: the e-mail at the provider must be the Werft address of the account
    const [me] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, ctx.userId));
    if (!me || emailOf(profile) !== me.email.toLowerCase()) return c.redirect(fail);
    if (!taken) await link(row, ctx.userId, profile.nameID);
    return c.redirect('/?loginMethods=linked');
  }
  const userId = await accountFor(row, profile);
  if (!userId || !(await providerAllows(row, userId))) {
    await rejected(row, ip, userId ? 'not-allowed' : 'not-linked', profile.nameID);
    return c.redirect(fail);
  }
  const code = await issueSignInCode(userId, ctx.target);
  return c.redirect(`/api/auth/sign-in-code?code=${code}`);
});

