import type { Context } from 'hono';
import { sql } from 'drizzle-orm';
import { AppError } from '../app/errors.js';
import { resolveClientIp } from './clientip.js';
import { db } from './db/index.js';

/**
 * Rate limits for public ways (invitation and share tokens, forms, sign-in) against guessing and flooding.
 * ADR 0285: counted in PostgreSQL so that all server processes share one limit – with two processes behind a load
 * balancer the limit would otherwise double. If the database cannot be reached the process counts in memory, so the
 * limiter never becomes a reason for an outage of its own.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

/** ADR 0285: client address – proxy headers only from trusted proxies (see clientip.ts) */
export function clientIp(c: Context): string {
  const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return resolveClientIp(c.req.raw.headers, socket) ?? 'unbekannt';
}

function memoryCount(key: string, windowMs: number): number {
  const now = Date.now();
  const b = buckets.get(key);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return 1;
  }
  return ++b.count;
}

let lastPrune = 0;
/** Counts one attempt for `key` in a window of `windowMs`; returns the count and when the window ends */
export async function consume(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
  const k = key.slice(0, 300);
  try {
    const rows = (await db.execute(sql`
      insert into rate_limit (key, count, reset_at) values (${k}, 1, now() + ${windowMs} * interval '1 millisecond')
      on conflict (key) do update set
        count = case when rate_limit.reset_at <= now() then 1 else rate_limit.count + 1 end,
        reset_at = case when rate_limit.reset_at <= now() then excluded.reset_at else rate_limit.reset_at end
      returning count, extract(epoch from reset_at) * 1000 as reset_ms`)) as unknown as { count: number; reset_ms: string | number }[];
    if (Date.now() - lastPrune > 300_000) {
      lastPrune = Date.now();
      void db.execute(sql`delete from rate_limit where reset_at < now() - interval '1 minute'`).catch(() => undefined);
    }
    return { count: Number(rows[0]!.count), resetAt: Number(rows[0]!.reset_ms) };
  } catch (e) {
    console.error('Begrenzung: Datenbank nicht erreichbar, zähle im Speicher', (e as Error).message);
    const count = memoryCount(k, windowMs);
    return { count, resetAt: buckets.get(k)!.resetAt };
  }
}

export async function hit(key: string, max: number, windowMs: number): Promise<void> {
  if ((await consume(key, windowMs)).count > max) throw new AppError(429, 'rate_limited', 'Zu viele Versuche – bitte warte einen Moment.');
}

/** Better Auth (sign-in, password reset): same shared counter */
export const betterAuthStorage = {
  consume: async (key: string, rule: { window: number; max: number }) => {
    const r = await consume(`auth:${key}`, rule.window * 1000);
    return r.count <= rule.max ? { allowed: true, retryAfter: null } : { allowed: false, retryAfter: Math.max(1, Math.ceil((r.resetAt - Date.now()) / 1000)) };
  },
};

/** Tests */
export async function resetRateLimits(): Promise<void> {
  buckets.clear();
  await db.execute(sql`delete from rate_limit`).catch(() => undefined);
}
