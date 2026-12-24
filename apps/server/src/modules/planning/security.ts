import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { publicAddress } from '../../platform/egress.js';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
export class PlanningError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public current?: unknown,
  ) {
    super(message);
  }
}
export const planningFail = (code: string, message: string, status = 400, current?: unknown): never => {
  throw new PlanningError(status, code, message, current);
};
export function planningKey(raw: string | undefined, instanceSecret?: string): Buffer {
  if (!raw && instanceSecret && instanceSecret.length >= 32)
    return createHmac('sha256', instanceSecret).update('werft:personal-calendar:v1').digest();
  if (!raw || !/^[a-fA-F0-9]{64}$/.test(raw))
    return planningFail(
      'provider_unconfigured',
      'Kalenderverbindungen sind noch nicht eingerichtet (Verschlüsselungsschlüssel).',
      503,
    );
  return Buffer.from(raw, 'hex');
}
export function sealPlan(value: unknown, key: Buffer, owner: string): string {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join(
    '.',
  );
}
export function openPlan<T>(value: string, key: Buffer, owner: string): T {
  try {
    const [v, iv, tag, data] = value.split('.');
    if (v !== '1' || !iv || !tag || !data) throw new Error();
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(owner));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8')) as T;
  } catch {
    return planningFail(
      'key_unavailable',
      'Kalenderzugang kann nicht entschlüsselt werden. Bitte die Verbindung erneuern.',
      503,
    );
  }
}
export const planHash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const planEqual = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** ADR 0271: same egress policy as webhooks */
export const planPublicAddress = (address: string): boolean => publicAddress(address);
export function planSafeLink(raw: string | null | undefined): string | null {
  try {
    const u = new URL(raw ?? '');
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
export interface PlanHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
/** DNS-Auflösung + gepinnte Adresse verhindert Rebinding. Redirects werden erneut geprüft. */
export async function planHttp(
  raw: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; allowHosts?: string[] } = {},
  redirects = 0,
): Promise<PlanHttpResponse> {
  let url: URL;
  try {
    url = new URL(raw.replace(/^webcal:/i, 'https:'));
  } catch {
    return planningFail('invalid_url', 'Bitte eine gültige Kalenderadresse eingeben.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    return planningFail(
      'forbidden_source_target',
      'Nur HTTPS-Kalenderadressen ohne eingebettete Zugangsdaten sind erlaubt.',
    );
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const trusted = (options.allowHosts ?? []).includes(url.host.toLowerCase());
  const addresses = await lookup(host, { all: true }).catch(() =>
    planningFail('source_unreachable', 'Der Kalenderserver ist nicht erreichbar.', 502),
  );
  if (!addresses.length || (!trusted && addresses.some((a) => !planPublicAddress(a.address))))
    return planningFail('forbidden_source_target', 'Diese Kalenderadresse ist nicht als externes Ziel erlaubt.');
  const target = addresses[0]!;
  const limit = 10 * 1024 * 1024;
  const result = await new Promise<PlanHttpResponse>((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: options.method ?? 'GET',
        headers: { accept: 'application/json, text/calendar, application/xml', ...options.headers },
        lookup: ((_h: unknown, _o: unknown, cb: (e: null, a: unknown, f?: number) => void) => {
          if ((_o as { all?: boolean })?.all) cb(null, [target]);
          else cb(null, target.address, target.family);
        }) as never,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (b: Buffer) => {
          size += b.length;
          if (size > limit) {
            res.destroy();
            reject(new PlanningError(502, 'source_too_large', 'Kalenderantwort überschreitet die Größenbegrenzung.'));
          } else chunks.push(b);
        });
        res.on('error', () => reject(new PlanningError(502, 'source_unreachable', 'Kalenderabruf unterbrochen.')));
        res.on('end', () => {
          try {
            let data = Buffer.concat(chunks);
            const enc = res.headers['content-encoding'];
            if (enc === 'gzip') data = gunzipSync(data, { maxOutputLength: limit });
            else if (enc === 'deflate') data = inflateSync(data, { maxOutputLength: limit });
            else if (enc === 'br') data = brotliDecompressSync(data, { maxOutputLength: limit });
            if (data.length > limit) throw new Error();
            resolve({
              status: res.statusCode ?? 502,
              headers: Object.fromEntries(
                Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]),
              ),
              body: data.toString('utf8'),
            });
          } catch {
            reject(new PlanningError(502, 'invalid_source', 'Kalenderantwort ist ungültig oder zu groß.'));
          }
        });
      },
    );
    const timeout = setTimeout(() => req.destroy(new Error('timeout')), 30000);
    req.on('close', () => clearTimeout(timeout));
    req.on('error', () => reject(new PlanningError(502, 'source_unreachable', 'Kalenderserver ist nicht erreichbar.')));
    if (options.body) req.write(options.body);
    req.end();
  });
  if ([301, 302, 303, 307, 308].includes(result.status)) {
    if (redirects >= 3 || !result.headers.location)
      return planningFail('invalid_redirect', 'Zu viele Weiterleitungen beim Kalenderabruf.', 502);
    const next = new URL(result.headers.location, url);
    if (next.origin !== url.origin && (options.headers?.authorization || (options.method && options.method !== 'GET')))
      return planningFail('unsafe_redirect', 'Der Kalenderzugang wurde auf einen anderen Server umgeleitet.', 502);
    return planHttp(next.href, options, redirects + 1);
  }
  return result;
}
