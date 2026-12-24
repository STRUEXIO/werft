import { config } from './config.js';

/** Explicit browser origins protect sibling hosts as well as unrelated sites.
 * Headerless native/API clients remain supported; browsers send Origin on writes/upgrades.
 */
export function trustedRequestOrigin(headers: Headers): boolean {
  const origin = headers.get('origin');
  if (!origin) return !headers.has('sec-fetch-site');
  const allowed = [config.publicUrl, ...config.trustedOrigins].map(value => value.replace(/\/+$/, ''));
  return origin !== 'null' && allowed.includes(origin);
}
