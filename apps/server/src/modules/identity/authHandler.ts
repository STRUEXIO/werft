import { APIError } from 'better-auth/api';
import { auth, createAuth } from '../../platform/auth.js';
import { unseal } from '../administration/vault.js';
import { provider } from './repository.js';
import { providerAllows, providerKey } from './service.js';

const instances = new Map<string, Promise<ReturnType<typeof createAuth>>>();
/** Jede Anfrage liest den aktuellen Stand: Sperren wirken auch auf bereits gestartete Anmeldungen. */
export async function identityAuthHandler(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const callback = path.startsWith('/api/auth/callback/');
  async function failure(status: number, message: string) {
    if (callback) {
      const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
      return new Response(null, { status: 302, headers: { location: session ? '/?loginMethods=error' : '/anmelden?providerError=1' } });
    }
    return Response.json({ message }, { status });
  }
  let key = path.match(/\/callback\/(oidc-[0-9a-f-]{36})$/)?.[1];
  if (['/api/auth/sign-in/social', '/api/auth/link-social'].includes(path)) {
    const body = await request.clone().json().catch(() => null) as { provider?: string } | null;
    key = typeof body?.provider === 'string' ? body.provider : undefined;
  }
  if (!key?.startsWith('oidc-')) return auth.handler(request);
  const row = await provider(key.slice(5));
  if (!row?.enabled || row.protocol !== 'oidc') return failure(400, 'Dieser Anmeldeanbieter ist nicht verfügbar.');
  const cacheKey = `${row.id}:${row.version}`;
  let instance = instances.get(cacheKey);
  if (!instance) {
    instance = (async () => {
      const secret = unseal<{ owner: string; value: string }>(row.secret);
      if (secret.owner !== row.id) throw new Error('Ungültiger Anbieterschlüssel');
      const configured = createAuth({
        providerId: providerKey(row.id), name: row.label, clientId: row.clientId, clientSecret: secret.value,
        discoveryUrl: `${row.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
        scopes: ['openid', 'email', 'profile'], pkce: true, requireIdTokenVerification: true,
        disableSignUp: true, disableImplicitSignUp: true, disableProviderLogout: true,
      }, async (userId) => {
        const current = await provider(row.id);
        if (!current || current.version !== row.version || !await providerAllows(current, userId))
          throw new APIError('FORBIDDEN', { message: 'Dieser Anmeldeanbieter ist für dein Konto nicht verfügbar.' });
      });
      const ctx = await configured.$context;
      const loaded = ctx.socialProviders.find((p) => p.id === providerKey(row.id));
      if (!loaded || loaded.issuer !== row.issuer) throw new Error('Issuer stimmt nicht überein');
      return configured;
    })();
    if (instances.size >= 30) instances.clear();
    instances.set(cacheKey, instance);
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const configured = await Promise.race([instance, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Zeitüberschreitung')), 12_000); })]);
    const response = await configured.handler(request);
    return callback && response.status >= 400 ? failure(response.status, 'Die Anmeldung ist fehlgeschlagen.') : response;
  } catch {
    instances.delete(cacheKey);
    return failure(503, 'Der Anmeldeanbieter ist nicht erreichbar oder nicht korrekt eingerichtet. Bitte nutze einen anderen Anmeldeweg.');
  } finally { clearTimeout(timeout); }
}
