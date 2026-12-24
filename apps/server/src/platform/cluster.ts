/*
 * ADR 0275: several server processes against one database (roadmap F1). Processes talk through PostgreSQL
 * LISTEN/NOTIFY – no extra service. Messages carry the sender's `processId` and are ignored by the sender itself.
 * NOTIFY payloads are limited to 8000 bytes: larger messages go through `cluster_relay` and the notification only
 * carries the row id. Fleeting by design – presence and editing traffic, nothing that must survive a restart.
 */
import { randomUUID } from 'node:crypto';
import { sql } from './db/index.js';

export const processId = randomUUID();
const INLINE_MAX = 7600;

type Handler = (msg: Record<string, unknown>) => void;
const handlers = new Map<string, Set<Handler>>();
const reconnects = new Set<() => void>();
const listening = new Set<string>();

/** Send to the other processes (fire and forget; failures only cost liveness, never data) */
export async function publish(channel: string, msg: Record<string, unknown>): Promise<void> {
  const json = JSON.stringify({ ...msg, o: processId });
  try {
    if (Buffer.byteLength(json) <= INLINE_MAX) {
      await sql`select pg_notify(${channel}, ${json})`;
      return;
    }
    const [row] = await sql<{ id: string }[]>`insert into cluster_relay (channel, payload) values (${channel}, ${json}) returning id`;
    await sql`select pg_notify(${channel}, ${JSON.stringify({ o: processId, ref: row!.id })})`;
  } catch (err) {
    console.error('Cluster-Nachricht', channel, err instanceof Error ? err.message : err);
  }
}

async function deliver(channel: string, raw: string) {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  if (msg.o === processId) return;
  if (typeof msg.ref === 'string' || typeof msg.ref === 'number') {
    const [row] = await sql<{ payload: string }[]>`select payload from cluster_relay where id = ${String(msg.ref)} and channel = ${channel}`;
    if (!row) return;
    try {
      msg = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      return;
    }
  }
  for (const fn of handlers.get(channel) ?? []) {
    try {
      fn(msg);
    } catch (err) {
      console.error('Cluster-Nachricht verarbeiten', channel, err);
    }
  }
}

/** Receive messages of the other processes. Listening starts with `startCluster` (or immediately, if already started). */
export function subscribe(channel: string, fn: Handler): void {
  let set = handlers.get(channel);
  if (!set) handlers.set(channel, (set = new Set()));
  set.add(fn);
  if (started) void listen(channel);
}

/** Called after the listening connection was lost and is back – state may have been missed (e.g. resync rooms) */
export function onReconnect(fn: () => void): void {
  reconnects.add(fn);
}

let started = false;
let firstConnect = true;
async function listen(channel: string) {
  if (listening.has(channel)) return;
  listening.add(channel);
  await sql.listen(
    channel,
    (payload) => void deliver(channel, payload),
    () => {
      // postgres.js calls this on every (re)connect of the listening connection
      if (firstConnect) return;
      for (const fn of reconnects) fn();
    },
  );
}

export async function startCluster(): Promise<void> {
  started = true;
  for (const ch of handlers.keys()) await listen(ch);
  firstConnect = false;
}

/** Old relay rows (larger messages) – only needed for seconds */
export async function pruneRelay(): Promise<void> {
  await sql`delete from cluster_relay where created_at < now() - interval '15 minutes'`;
}

/**
 * Run `fn` in at most one process at a time (session advisory lock on a reserved connection). Others skip this round.
 * For periodic work that is safe but wasteful to run in parallel (housekeeping, mailbox polling).
 */
export async function singleton(name: string, fn: () => Promise<unknown>): Promise<boolean> {
  const conn = await sql.reserve();
  try {
    const [r] = await conn<{ ok: boolean }[]>`select pg_try_advisory_lock(hashtext(${'werft:' + name})) as ok`;
    if (!r?.ok) return false;
    try {
      await fn();
    } finally {
      await conn`select pg_advisory_unlock(hashtext(${'werft:' + name}))`;
    }
    return true;
  } finally {
    conn.release();
  }
}
