/*
 * ADR 0285: client address behind proxies. Proxy headers (X-Forwarded-For, X-Real-IP, CF-Connecting-IP) are only
 * believed when the direct peer (socket address) is a trusted proxy. Otherwise anyone reaching Werft directly could
 * pick any address and slip past rate limits or forge the audit log.
 *
 * Policy: `trusted` is a list of CIDR ranges and the keywords `private` (loopback, RFC 1918, CGNAT, link-local,
 * IPv6 ULA – typical for Docker networks and an internal load balancer), `none` and `all`. Default `private`.
 * `header` names the header to read. With X-Forwarded-For the address is taken from the right: the first entry that
 * is not itself a trusted proxy – entries further left could have been written by the client.
 * The policy comes from `WERFT_TRUSTED_PROXIES` / `WERFT_CLIENT_IP_HEADER` (win) or the administration.
 */
import { isIP } from 'node:net';

export type ClientIpHeader = 'x-forwarded-for' | 'x-real-ip' | 'cf-connecting-ip';
export const CLIENT_IP_HEADERS: readonly ClientIpHeader[] = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'];

export interface ProxyPolicy {
  trusted: string;
  header: ClientIpHeader;
}

export const DEFAULT_POLICY: ProxyPolicy = { trusted: 'private', header: 'x-forwarded-for' };

const PRIVATE = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'];

interface Range {
  v6: boolean;
  base: bigint;
  bits: number;
}

/** "::ffff:10.0.0.1" → "10.0.0.1"; strips brackets, ports and zone ids */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (s.startsWith('[')) s = s.slice(1, s.indexOf(']') > 0 ? s.indexOf(']') : undefined);
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  const zone = s.indexOf('%');
  if (zone > 0) s = s.slice(0, zone);
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(s)) s = s.slice(7);
  return isIP(s) ? s.toLowerCase() : null;
}

function toBig(ip: string): { v6: boolean; n: bigint } {
  if (isIP(ip) === 4) return { v6: false, n: ip.split('.').reduce((a, p) => (a << 8n) + BigInt(Number(p)), 0n) };
  const [head, tail] = ip.includes('::') ? ip.split('::') : [ip, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  // embedded IPv4 at the end ("::ffff:1.2.3.4" not normalized, "64:ff9b::1.2.3.4")
  const expand = (parts: string[]) =>
    parts.flatMap((p) => (p.includes('.') ? (() => { const v = toBig(p).n; return [Number(v >> 16n).toString(16), Number(v & 0xffffn).toString(16)]; })() : [p]));
  const hh = expand(h);
  const tt = expand(t);
  const groups = tail === null ? hh : [...hh, ...Array(8 - hh.length - tt.length).fill('0'), ...tt];
  return { v6: true, n: groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g || '0', 16)), 0n) };
}

function parseRange(s: string): Range | null {
  const [addr, len] = s.split('/');
  const ip = normalizeIp(addr);
  if (!ip) return null;
  const { v6, n } = toBig(ip);
  const max = v6 ? 128 : 32;
  const bits = len === undefined ? max : Number(len);
  if (!Number.isInteger(bits) || bits < 0 || bits > max || (len !== undefined && !/^\d{1,3}$/.test(len))) return null;
  const shift = BigInt(max - bits);
  return { v6, base: (n >> shift) << shift, bits };
}

/** Validates a policy text; returns the problem entries (empty = fine) */
export function invalidEntries(trusted: string): string[] {
  return trusted
    .split(/[\s,]+/)
    .filter(Boolean)
    .filter((e) => !['private', 'none', 'all'].includes(e.toLowerCase()) && !parseRange(e));
}

interface Compiled {
  all: boolean;
  ranges: Range[];
}
const compiledCache = new Map<string, Compiled>();
function compile(trusted: string): Compiled {
  const hit = compiledCache.get(trusted);
  if (hit) return hit;
  const parts = trusted.split(/[\s,]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  const out: Compiled = { all: parts.includes('all'), ranges: [] };
  for (const p of parts) {
    if (p === 'private') out.ranges.push(...PRIVATE.map((r) => parseRange(r)!));
    else if (p !== 'none' && p !== 'all') {
      const r = parseRange(p);
      if (r) out.ranges.push(r);
    }
  }
  if (compiledCache.size > 20) compiledCache.clear();
  compiledCache.set(trusted, out);
  return out;
}

export function isTrusted(ip: string, trusted: string): boolean {
  const c = compile(trusted);
  if (c.all) return true;
  const n = normalizeIp(ip);
  if (!n) return false;
  const { v6, n: v } = toBig(n);
  return c.ranges.some((r) => r.v6 === v6 && (v >> BigInt((v6 ? 128 : 32) - r.bits)) === (r.base >> BigInt((v6 ? 128 : 32) - r.bits)));
}

/**
 * Client address for one request. Without a socket address (in-process calls, tests) the header is used as before –
 * such a request cannot come from the network.
 */
export function resolveClientIp(headers: Headers, socket: string | null | undefined, policy: ProxyPolicy = currentPolicy()): string | null {
  const peer = normalizeIp(socket);
  if (socket && !peer) return null;
  if (peer && !isTrusted(peer, policy.trusted)) return peer;
  const value = headers.get(policy.header);
  if (!value) return peer;
  if (policy.header !== 'x-forwarded-for') return normalizeIp(value.split(',')[0]) ?? peer;
  const chain = value.split(',').map((s) => normalizeIp(s)).filter((s): s is string => !!s);
  for (let i = chain.length - 1; i >= 0; i--) if (!isTrusted(chain[i]!, policy.trusted) || i === 0) return chain[i]!;
  return peer;
}

// ---------- current policy (environment wins, then the administration, then the default) ----------
let fromSettings: ProxyPolicy | null = null;

export function envPolicy(): Partial<ProxyPolicy> {
  const trusted = process.env.WERFT_TRUSTED_PROXIES?.trim();
  const header = process.env.WERFT_CLIENT_IP_HEADER?.trim().toLowerCase() as ClientIpHeader | undefined;
  return {
    ...(trusted ? { trusted } : {}),
    ...(header && CLIENT_IP_HEADERS.includes(header) ? { header } : {}),
  };
}

export function currentPolicy(): ProxyPolicy {
  return { ...DEFAULT_POLICY, ...(fromSettings ?? {}), ...envPolicy() };
}

/** Set by the administration module (start, change, periodic refresh for other processes) */
export function setSettingsPolicy(p: Partial<ProxyPolicy> | null): void {
  fromSettings = p ? { ...DEFAULT_POLICY, ...p } : null;
}
