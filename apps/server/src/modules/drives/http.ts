import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { config } from '../../app/config.js';
import { AppError } from '../../app/errors.js';
import { publicAddress } from '../../platform/egress.js';

/**
 * ADR 0363: outgoing requests to storage services under the egress policy of ADR 0271. Every resolved address must be
 * global unicast – except the hosts of a service the admin marked as „in the own network“ (`trusted`). The address is
 * checked while connecting (no DNS rebinding). Redirects are followed by hand (at most 4); the authorization header is
 * dropped as soon as the origin changes (OneDrive hands out pre-authorised download addresses on other hosts).
 */
export interface DriveResponse {
  status: number;
  headers: Record<string, string>;
  body: IncomingMessage;
  url: string;
}
export interface DriveRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** hosts (host:port, lower case) that may resolve to private addresses */
  trusted?: ReadonlySet<string>;
  timeoutMs?: number;
}

export const unavailable = (message = 'Der Speicherdienst ist gerade nicht erreichbar.') => new AppError(502, 'drive_unavailable', message);

function lookupFor(trusted: boolean) {
  return ((hostname: string, options: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { all: true }, (err, list) => {
      if (err) return cb(err, '');
      const addrs = list as LookupAddress[];
      if (!addrs.length || (!trusted && addrs.some((a) => !publicAddress(a.address)))) return cb(new Error('refused'), '');
      if (options?.all) return cb(null, addrs);
      cb(null, addrs[0]!.address, addrs[0]!.family);
    });
  }) as never;
}

export function hostKey(u: URL) {
  return u.host.toLowerCase();
}

function check(u: URL, trusted: ReadonlySet<string>) {
  const isTrusted = trusted.has(hostKey(u));
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isTrusted)) throw unavailable('Der Speicherdienst ist nur über https erreichbar.');
  if (u.username || u.password) throw unavailable('Adressen mit Zugangsdaten werden nicht abgerufen.');
  const literal = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && !isTrusted && !publicAddress(literal)) throw unavailable('Diese Adresse liegt im internen Netz und ist für den Dienst nicht freigegeben.');
  return isTrusted;
}

function once(u: URL, opts: DriveRequest, isTrusted: boolean): Promise<IncomingMessage> {
  const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  return new Promise((resolve, reject) => {
    const req = send(u, { method: opts.method ?? 'GET', lookup: lookupFor(isTrusted), headers: { 'user-agent': `Werft/${config.version}`, ...opts.headers } }, (res) => {
      clearTimeout(timer);
      // an idle body must not hang forever
      res.setTimeout(timeoutMs * 2, () => res.destroy(new Error('timeout')));
      resolve(res);
    });
    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs);
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export async function driveFetch(raw: string, opts: DriveRequest = {}): Promise<DriveResponse> {
  const trusted = opts.trusted ?? new Set<string>();
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw unavailable('Ungültige Adresse des Speicherdienstes.');
  }
  let headers = { ...opts.headers };
  const origin = u.origin;
  for (let hop = 0; hop <= 4; hop++) {
    const isTrusted = check(u, trusted);
    let res: IncomingMessage;
    try {
      res = await once(u, { ...opts, headers }, isTrusted);
    } catch {
      throw unavailable();
    }
    const status = res.statusCode ?? 502;
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && location && (opts.method ?? 'GET') === 'GET') {
      res.resume();
      if (hop === 4) throw unavailable('Zu viele Weiterleitungen beim Speicherdienst.');
      u = new URL(location, u);
      if (u.origin !== origin) {
        const { authorization: _a, Authorization: _b, ...rest } = headers;
        headers = rest;
      }
      continue;
    }
    return { status, url: u.toString(), body: res, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')])) };
  }
  throw unavailable();
}

/** Body as text (at most `max` bytes – bigger answers are refused) */
export async function readText(res: DriveResponse, max = 4 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of res.body as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > max) {
        res.body.destroy();
        throw unavailable('Die Antwort des Speicherdienstes ist zu groß.');
      }
      chunks.push(c);
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw unavailable();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson<T>(res: DriveResponse): Promise<T> {
  const text = await readText(res);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw unavailable('Der Speicherdienst hat keine gültige Antwort geliefert.');
  }
}

export function drain(res: DriveResponse) {
  res.body.resume();
}

/** Body as a web stream (for passing a download through) */
export function webStream(res: DriveResponse): ReadableStream<Uint8Array> {
  return Readable.toWeb(res.body) as ReadableStream<Uint8Array>;
}

/** Hosts of a service that may be private (only when the admin marked it as internal) */
export function trustedHosts(internal: boolean | undefined, ...urls: (string | undefined | null)[]): Set<string> {
  const out = new Set<string>();
  if (!internal) return out;
  for (const raw of urls) {
    if (!raw) continue;
    try {
      out.add(hostKey(new URL(raw)));
    } catch {
      /* ignored */
    }
  }
  return out;
}
