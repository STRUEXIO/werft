/**
 * F10 (ADR 0290, 0292): app registrations saved in the administration (secret sealed in the vault). Environment
 * variables (`WERFT_PLAN_MICROSOFT_CLIENT_ID`, `…_SECRET`, `…_TENANT`; `WERFT_PLAN_GOOGLE_CLIENT_ID`, `…_SECRET`) win.
 * Loaded with the runtime settings in every process.
 */
export interface OAuthApp {
  tenant: string;
  clientId: string;
  clientSecret: string;
}
export type OAuthProvider = 'microsoft' | 'google';
const saved: Record<OAuthProvider, OAuthApp | null> = { microsoft: null, google: null };
export const setOAuthApp = (provider: OAuthProvider, app: OAuthApp | null) => {
  saved[provider] = app;
};
export const setMicrosoftApp = (app: OAuthApp | null) => setOAuthApp('microsoft', app);
const env = (name: string) => process.env['WERFT_PLAN_' + name] || undefined;
/** the effective app and where it comes from */
export function oauthApp(provider: OAuthProvider): (OAuthApp & { origin: 'server' | 'instance' }) | null {
  const p = provider.toUpperCase();
  const id = env(`${p}_CLIENT_ID`);
  const secret = env(`${p}_CLIENT_SECRET`);
  if (id && secret) return { clientId: id, clientSecret: secret, tenant: provider === 'microsoft' ? (env('MICROSOFT_TENANT') ?? 'common') : 'common', origin: 'server' };
  const s = saved[provider];
  return s ? { ...s, origin: 'instance' } : null;
}
export const microsoftApp = () => oauthApp('microsoft');
export const googleApp = () => oauthApp('google');
