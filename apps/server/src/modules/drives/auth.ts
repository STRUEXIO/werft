import { eq } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { config } from '../../app/config.js';
import { AppError } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { oauthApp } from '../../platform/oauthApps.js';
import { endpoints } from './adapters.js';
import { openFor, sealFor } from './crypto.js';
import { driveFetch, readJson, readText, trustedHosts, unavailable } from './http.js';
import { driveAccount, type driveService } from './schema.js';

/**
 * ADR 0363: sign-in with storage services. OneDrive/SharePoint: Microsoft identity platform (delegated with PKCE, or
 * app access with client credentials for service accounts). OpenCloud: any OpenID Connect provider found by discovery
 * (the built-in IdP or Keycloak). Otherwise user name + password/app token (Basic). Tokens are sealed per account and
 * refreshed under a row lock, so two processes do not refresh at the same time.
 */
export type ServiceRow = typeof driveService.$inferSelect;
export type AccountRow = typeof driveAccount.$inferSelect;

export type AccountSecret =
  | { kind: 'oauth'; accessToken: string; refreshToken?: string | null; expiresAt: number }
  | { kind: 'password'; username: string; password: string }
  | { kind: 'app'; accessToken?: string; expiresAt?: number };

export const redirectUri = () => `${config.publicUrl}/api/me/drives/oauth/callback`;
const MS_COMMON = new Set(['common', 'organizations', 'consumers']);

export function serviceSecret(s: ServiceRow): string | null {
  return s.secret ? openFor<string>(s.secret, `service:${s.id}`) : null;
}
export const sealServiceSecret = (id: string, secret: string) => sealFor(secret, `service:${id}`);

export function clientOf(s: ServiceRow): { clientId: string; clientSecret: string | null; tenant: string } {
  if (s.kind === 'onedrive' && s.config.useMicrosoftApp) {
    const app = oauthApp('microsoft');
    if (!app) throw new AppError(409, 'drive_unavailable', 'Die Microsoft-App ist in der Verwaltung noch nicht eingerichtet.');
    return { clientId: app.clientId, clientSecret: app.clientSecret, tenant: s.config.tenant ?? app.tenant ?? 'common' };
  }
  if (!s.config.clientId) throw new AppError(409, 'drive_unavailable', 'Für diesen Speicherdienst ist keine Anmeldung eingerichtet.');
  return { clientId: s.config.clientId, clientSecret: serviceSecret(s), tenant: s.config.tenant ?? 'common' };
}

export const trustedOf = (s: ServiceRow) => trustedHosts(s.config.internal, s.config.baseUrl, s.config.issuer);

const discovery = new Map<string, { at: number; authorize: string; token: string }>();
async function oidcEndpoints(s: ServiceRow) {
  const issuer = (s.config.issuer ?? s.config.baseUrl ?? '').replace(/\/+$/, '');
  const hit = discovery.get(issuer);
  if (hit && Date.now() - hit.at < 600_000) return hit;
  const res = await driveFetch(`${issuer}/.well-known/openid-configuration`, { trusted: trustedOf(s), headers: { accept: 'application/json' } });
  if (res.status !== 200) {
    res.body.resume();
    throw unavailable('Die Anmeldung des Speicherdienstes ist nicht erreichbar (OpenID-Konfiguration).');
  }
  const d = await readJson<{ authorization_endpoint?: string; token_endpoint?: string }>(res);
  if (!d.authorization_endpoint || !d.token_endpoint) throw unavailable('Die OpenID-Konfiguration des Speicherdienstes ist unvollständig.');
  const out = { at: Date.now(), authorize: d.authorization_endpoint, token: d.token_endpoint };
  discovery.set(issuer, out);
  return out;
}

export async function endpointsOf(s: ServiceRow): Promise<{ authorize: string; token: string }> {
  if (s.kind === 'onedrive') {
    const { tenant } = clientOf(s);
    return { authorize: `${endpoints.login}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`, token: `${endpoints.login}/${encodeURIComponent(tenant)}/oauth2/v2.0/token` };
  }
  return oidcEndpoints(s);
}

export function scopesOf(s: ServiceRow): string {
  if (s.kind === 'onedrive') {
    const files = s.config.write ? 'Files.ReadWrite.All' : 'Files.Read.All';
    const sites = s.config.sharePoint ? (s.config.write ? ' Sites.ReadWrite.All' : ' Sites.Read.All') : '';
    return `openid profile email offline_access User.Read ${files}${sites}`;
  }
  return 'openid profile email offline_access';
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
}
export async function tokenRequest(s: ServiceRow, params: Record<string, string>): Promise<TokenResponse & { access_token: string }> {
  const { clientId, clientSecret } = clientOf(s);
  const { token } = await endpointsOf(s);
  const body = new URLSearchParams({ client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), ...params }).toString();
  const res = await driveFetch(token, { method: 'POST', body, trusted: trustedOf(s), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' } });
  let data: TokenResponse = {};
  try {
    data = JSON.parse(await readText(res, 256 * 1024)) as TokenResponse;
  } catch {
    /* handled below */
  }
  if (res.status === 400 || res.status === 401) {
    if (data.error === 'invalid_grant' || data.error === 'interaction_required') throw new AppError(409, 'drive_reauth', 'Der Zugang ist abgelaufen – bitte die Verbindung erneuern.');
    throw new AppError(502, 'drive_unavailable', `Die Anmeldung beim Speicherdienst wurde abgelehnt${data.error ? ` (${data.error})` : ''}.`);
  }
  if (res.status !== 200 || !data.access_token) throw unavailable('Die Anmeldung beim Speicherdienst ist fehlgeschlagen.');
  return data as TokenResponse & { access_token: string };
}

/** Stable identity and display name from the id token (taken straight from the token endpoint over TLS) */
export function identityOf(s: ServiceRow, idToken: string | undefined, accessToken: string): { identity: string; account: string } {
  let claims: Record<string, unknown> = {};
  for (const t of [idToken, accessToken]) {
    if (!t) continue;
    try {
      claims = decodeJwt(t);
      break;
    } catch {
      /* next */
    }
  }
  const name = String(claims.preferred_username ?? claims.email ?? claims.upn ?? claims.name ?? '').slice(0, 200);
  if (s.kind === 'onedrive') {
    const tid = String(claims.tid ?? ''),
      oid = String(claims.oid ?? claims.sub ?? '');
    if (!oid) throw unavailable('Microsoft hat keine Kontokennung geliefert.');
    return { identity: `ms:${tid}:${oid}`, account: name || oid };
  }
  const sub = String(claims.sub ?? '');
  if (!sub) throw unavailable('Der Anmeldedienst hat keine Kontokennung geliefert.');
  return { identity: `oidc:${String(claims.iss ?? '')}|${sub}`, account: name || sub };
}

export function tokensFrom(t: TokenResponse & { access_token: string }, previous?: string | null): AccountSecret {
  return { kind: 'oauth', accessToken: t.access_token, refreshToken: t.refresh_token ?? previous ?? null, expiresAt: Date.now() + Math.max(60, Number(t.expires_in) || 3600) * 1000 };
}

const fresh = (expiresAt: number | undefined) => !!expiresAt && expiresAt - Date.now() > 90_000;

async function markReauth(id: string, message: string) {
  await db.update(driveAccount).set({ state: 'reauth', error: message }).where(eq(driveAccount.id, id));
}

/** Authorization header for an account – refreshes OAuth and app tokens under a row lock */
export async function authHeader(s: ServiceRow, a: AccountRow, force = false): Promise<string> {
  const secret = openFor<AccountSecret>(a.secret, a.id);
  if (secret.kind === 'password') return 'Basic ' + Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
  if (!force && fresh(secret.expiresAt) && secret.accessToken) return `Bearer ${secret.accessToken}`;
  if (a.state === 'reauth' && secret.kind === 'oauth') throw new AppError(409, 'drive_reauth', 'Der Zugang ist abgelaufen – bitte die Verbindung erneuern.');
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(driveAccount).where(eq(driveAccount.id, a.id)).for('update');
      if (!row) throw new AppError(409, 'drive_no_account', 'Diese Verbindung gibt es nicht mehr.');
      const cur = openFor<AccountSecret>(row.secret, row.id);
      if (cur.kind === 'password') return 'Basic ' + Buffer.from(`${cur.username}:${cur.password}`).toString('base64');
      // someone else refreshed meanwhile
      if (cur.accessToken && fresh(cur.expiresAt) && (!force || cur.accessToken !== secret.accessToken)) return `Bearer ${cur.accessToken}`;
      let next: AccountSecret & { accessToken?: string };
      if (cur.kind === 'app') {
        const { tenant } = clientOf(s);
        if (MS_COMMON.has(tenant)) throw new AppError(409, 'drive_unavailable', 'Für App-Zugriff braucht der Dienst einen festen Microsoft-Mandanten (keine Angabe „common“).');
        const t = await tokenRequest(s, { grant_type: 'client_credentials', scope: `${new URL(endpoints.graph).origin}/.default` });
        next = { kind: 'app', accessToken: t.access_token, expiresAt: Date.now() + Math.max(60, Number(t.expires_in) || 3600) * 1000 };
      } else {
        if (!cur.refreshToken) throw new AppError(409, 'drive_reauth', 'Der Zugang ist abgelaufen – bitte die Verbindung erneuern.');
        const t = await tokenRequest(s, { grant_type: 'refresh_token', refresh_token: cur.refreshToken, scope: scopesOf(s) });
        next = tokensFrom(t, cur.refreshToken);
      }
      await tx.update(driveAccount).set({ secret: sealFor(next, row.id), state: 'ok', error: null }).where(eq(driveAccount.id, row.id));
      return `Bearer ${(next as { accessToken: string }).accessToken}`;
    });
  } catch (e) {
    if (e instanceof AppError && e.code === 'drive_reauth') await markReauth(a.id, e.message);
    throw e;
  }
}
