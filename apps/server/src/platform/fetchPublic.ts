import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { config } from '../app/config.js';
import { publicAddress } from './egress.js';

/**
 * ADR 0318: read a page that a person entered (link title, link check) – under the egress policy of ADR 0271.
 * Only http/https on the usual ports, every resolved address must be global unicast (checked when connecting, so
 * DNS rebinding cannot slip in), redirects are followed by hand (at most 3, each checked again), no cookies, no
 * credentials, small time and size limits. Tests may allow private addresses with WERFT_LINK_ALLOW_PRIVATE=1.
 */
export interface PublicResponse {
  status: number;
  url: string;
  contentType: string;
  /** at most `maxBytes`, decoded as UTF-8 (only read for GET) */
  body: string;
}
export class FetchRefused extends Error {}

const PORTS = new Set(['', '80', '443', '8080', '8443']);
const allowPrivate = () => process.env.WERFT_LINK_ALLOW_PRIVATE === '1';

export const safeLookup = ((hostname: string, options: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
  dnsLookup(hostname, { all: true }, (err, list) => {
    if (err) return cb(err, '');
    const addrs = list as LookupAddress[];
    if (!allowPrivate() && (!addrs.length || addrs.some((a) => !publicAddress(a.address)))) return cb(new FetchRefused('Adresse im internen Netz ist nicht erlaubt'), '');
    if (options?.all) return cb(null, addrs);
    cb(null, addrs[0]!.address, addrs[0]!.family);
  });
}) as never;

/** Throws FetchRefused for addresses Werft does not call at all */
export function checkTarget(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchRefused('Ungültige Adresse');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchRefused('Nur http und https');
  if (u.username || u.password) throw new FetchRefused('Adressen mit Zugangsdaten werden nicht abgerufen');
  if (!PORTS.has(u.port) && !allowPrivate()) throw new FetchRefused('Ungewöhnlicher Port');
  const literal = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && !allowPrivate() && !publicAddress(literal)) throw new FetchRefused('Adresse im internen Netz ist nicht erlaubt');
  if (!isIP(literal) && !allowPrivate() && (/^localhost$/i.test(literal) || /\.(local|internal|localhost|lan|home\.arpa)$/i.test(literal))) throw new FetchRefused('Adresse im internen Netz ist nicht erlaubt');
  return u;
}

function once(u: URL, method: 'GET' | 'HEAD', maxBytes: number, timeoutMs: number, json = false): Promise<{ res: IncomingMessage; body: string }> {
  const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(u, { method, lookup: safeLookup, timeout: timeoutMs, headers: { 'user-agent': `Werft-Linkpruefung/${config.version} (+${config.publicUrl})`, accept: json ? 'application/json,application/jwk-set+json' : 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'de,en;q=0.8' } }, (res) => {
      const accepted = json ? /^application\/(?:json|jwk-set\+json)\b/i : /text\/html|application\/xhtml/i;
      if (method === 'HEAD' || !accepted.test(String(res.headers['content-type'] ?? ''))) {
        res.resume();
        return resolve({ res, body: '' });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        chunks.push(c);
        if (size >= maxBytes) res.destroy();
      });
      const done = () => resolve({ res, body: Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8') });
      res.on('end', done);
      res.on('close', done);
      res.on('error', () => done());
    });
    const timer = setTimeout(() => req.destroy(new Error('Zeitüberschreitung')), timeoutMs);
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', (e) => (clearTimeout(timer), reject(e)));
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
}

export async function fetchPublic(raw: string, opts: { method?: 'GET' | 'HEAD'; maxBytes?: number; timeoutMs?: number; json?: boolean } = {}): Promise<PublicResponse> {
  let u = checkTarget(raw);
  for (let hop = 0; hop <= 3; hop++) {
    const { res, body } = await once(u, opts.method ?? 'GET', opts.maxBytes ?? 512 * 1024, opts.timeoutMs ?? 8000, opts.json);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (status >= 300 && status < 400 && location) {
      if (opts.json || hop === 3) throw new Error('Zu viele Weiterleitungen');
      u = checkTarget(new URL(location, u).toString());
      continue;
    }
    return { status, url: u.toString(), contentType: String(res.headers['content-type'] ?? ''), body };
  }
  throw new Error('Zu viele Weiterleitungen');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euro: '€', hellip: '…' };
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** Title of an HTML page: og:title, then <title>; whitespace folded, at most 200 characters */
export function titleOfHtml(html: string): string | null {
  const meta = /<meta\b[^>]*\bproperty\s*=\s*["']og:title["'][^>]*>/i.exec(html)?.[0] ?? /<meta\b[^>]*\bname\s*=\s*["']twitter:title["'][^>]*>/i.exec(html)?.[0];
  const fromMeta = meta ? /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(meta) : null;
  const raw = fromMeta ? (fromMeta[1] ?? fromMeta[2] ?? '') : (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  const t = decodeEntities(raw.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  return t || null;
}
