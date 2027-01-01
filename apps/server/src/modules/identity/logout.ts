import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createLocalJWKSet, jwtVerify } from 'jose';
import type { AppEnv } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { notifyMeChanged } from '../../platform/events.js';
import { fetchPublic } from '../../platform/fetchPublic.js';
import { hit } from '../../platform/ratelimit.js';
import { provider } from './repository.js';
import { providerKey } from './service.js';

const event = 'http://schemas.openid.net/event/backchannel-logout';
const keys = new Map<string, { until: number; resolve: ReturnType<typeof createLocalJWKSet> }>();
async function metadata(url: string) {
  const response = await fetchPublic(url, { json: true, maxBytes: 256 * 1024, timeoutMs: 4000 });
  if (response.status !== 200 || !response.url.startsWith('https:')) throw new Error('OIDC discovery');
  return JSON.parse(response.body);
}
async function signingKeys(issuer: string) {
  const cached = keys.get(issuer);
  if (cached && cached.until > Date.now()) return cached.resolve;
  const doc = await metadata(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration');
  if (doc.issuer !== issuer || typeof doc.jwks_uri !== 'string' || !doc.jwks_uri.startsWith('https://')) throw new Error('OIDC issuer');
  const resolve = createLocalJWKSet(await metadata(doc.jwks_uri));
  if (keys.size >= 64) keys.clear();
  keys.set(issuer, { resolve, until: Date.now() + 60_000 });
  return resolve;
}

/** Subject-wide logout for one issuer/client pair. No browser cookies or local sign-in required. */
export const backchannel = new Hono<AppEnv>();
backchannel.post('/api/oidc/:id/logout', bodyLimit({ maxSize: 32_768 }), async c => {
  c.header('Cache-Control', 'no-store');
  const id = c.req.param('id');
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return c.body(null, 400);
  const row = await provider(id);
  if (!row?.enabled || row.protocol !== 'oidc') return c.body(null, 400);
  await hit('oidc-logout:' + id, 300, 60_000);
  if (c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded') return c.body(null, 400);
  const tokens = new URLSearchParams(await c.req.text()).getAll('logout_token');
  if (tokens.length !== 1 || !tokens[0]) return c.body(null, 400);
  const resolve = await signingKeys(row.issuer).catch(() => null);
  if (!resolve) return c.body(null, 503);
  const verified = await jwtVerify(tokens[0], resolve, {
    algorithms: ['RS256', 'ES256', 'PS256'], issuer: row.issuer, audience: row.clientId,
    maxTokenAge: '5m', clockTolerance: 5, requiredClaims: ['jti', 'sub', 'iat', 'events'],
  }).catch(() => null);
  const claims = verified?.payload;
  const events = claims?.events;
  if (!claims || 'nonce' in claims || !claims.sub || typeof claims.sub !== 'string' ||
      !claims.jti || typeof claims.jti !== 'string' || !events || typeof events !== 'object' ||
      !(event in events) || !events[event] || typeof events[event] !== 'object' || Array.isArray(events[event])) return c.body(null, 400);
  const { jti, sub } = claims;
  const ok = await db.transaction(async tx => {
    const [current] = await tx.select().from(s.identityProvider).where(eq(s.identityProvider.id, id)).for('share');
    if (!current?.enabled || current.version !== row.version) return false;
    await tx.delete(s.samlCache).where(lt(s.samlCache.expiresAt, new Date()));
    const receipt = await tx.insert(s.samlCache).values({ key: 'logout:' + id + ':' + jti, value: '', expiresAt: new Date(Date.now() + 600_000) })
      .onConflictDoNothing().returning({ key: s.samlCache.key });
    if (!receipt.length) return true;
    const source = providerKey(id);
    const accounts = await tx.select({ userId: s.account.userId }).from(s.account)
      .where(and(eq(s.account.providerId, source), eq(s.account.accountId, sub)));
    for (const { userId } of accounts) {
      const ended = await tx.delete(s.session).where(and(eq(s.session.userId, userId), eq(s.session.loginProvider, source))).returning({ id: s.session.id });
      await notifyMeChanged(tx, userId);
      await audit(tx, { action: 'identity.logout', target: userId, detail: { provider: id, ended: ended.length } });
    }
    return true;
  });
  return c.body(null, ok ? 200 : 400);
});
