/*
 * ADR 0283: monitoring. `/metrics` in Prometheus text format, protected by a monitoring token – created in the
 * administration (only its checksum is stored, the secret is shown once) or fixed by `WERFT_METRICS_TOKEN` (wins).
 * Without a token the endpoint does not exist (404). Values are counts and states only – no names, no content.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { MonitoringDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema } from '../../platform/db/index.js';
import { isDraining } from '../../platform/lifecycle.js';
import { render, type Gauge } from '../../platform/metrics.js';
import { runOperation } from '../../platform/ops.js';
import { connectionCount } from '../../platform/realtime.js';
import { getInstance } from '../administration/repository.js';
import { backup } from '../administration/storage.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';

const PREFIX = 'wmon_';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const envToken = () => process.env.WERFT_METRICS_TOKEN?.trim() || null;

export async function dto(actor: SessionUser): Promise<MonitoringDto> {
  requireInstanceAdmin(actor);
  const m = (await getInstance())?.monitoring ?? null;
  const url = `${config.publicUrl}/metrics`;
  if (envToken()) return { origin: 'server', prefix: null, createdAt: null, url };
  return m ? { origin: 'instance', prefix: m.prefix, createdAt: m.createdAt, url } : { origin: 'off', prefix: null, createdAt: null, url };
}

async function setMonitoring(actor: SessionUser, opId: string, value: { hash: string; prefix: string; createdAt: string } | null, secret: string | null) {
  return runOperation({ scope: 'instance', actorId: actor.id, opId, kind: 'instance.monitoring', request: { enabled: !!value } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, monitoring: value })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { monitoring: value } });
    return { secret };
  }, () => ({ secret: null }));
}

export async function createToken(actor: SessionUser, opId: string) {
  requireInstanceAdmin(actor);
  const secret = PREFIX + randomBytes(32).toString('base64url');
  const r = await setMonitoring(actor, opId, { hash: hash(secret), prefix: secret.slice(0, 12), createdAt: new Date().toISOString() }, secret);
  return { ...(await dto(actor)), secret: r.body.secret };
}

export async function removeToken(actor: SessionUser, opId: string) {
  requireInstanceAdmin(actor);
  await setMonitoring(actor, opId, null, null);
  return dto(actor);
}

/** Bearer check – constant time; false when no token exists at all (endpoint hidden) */
export async function authorized(header: string | undefined): Promise<'ok' | 'denied' | 'off'> {
  const given = /^Bearer\s+(\S{10,200})$/i.exec(header ?? '')?.[1] ?? '';
  const env = envToken();
  const expected = env ? hash(env) : (await getInstance())?.monitoring?.hash;
  if (!expected) return 'off';
  const a = Buffer.from(hash(given), 'hex');
  const b = Buffer.from(expected, 'hex');
  return given && a.length === b.length && timingSafeEqual(a, b) ? 'ok' : 'denied';
}

let cache: { at: number; gauges: Gauge[] } | null = null;
async function dbGauges(): Promise<Gauge[]> {
  if (cache && Date.now() - cache.at < 10_000) return cache.gauges;
  const t0 = performance.now();
  let up = 1;
  try {
    await db.execute(sql`select 1`);
  } catch {
    up = 0;
  }
  const latency = (performance.now() - t0) / 1000;
  const rows = up
    ? ((await db.execute(sql`
      select
        (select count(*) from "user") as users,
        (select count(*) from workspace where archived_at is null) as workspaces,
        (select count(*) from project where trashed_at is null) as projects,
        (select count(*) from session where expires_at > now()) as sessions,
        (select count(*) from job where status = 'pending') as jobs_pending,
        (select count(*) from job where status = 'pending' and run_at < now() - interval '5 minutes') as jobs_overdue,
        (select count(*) from job where status = 'failed') as jobs_failed,
        (select count(*) from audit_log where action = 'auth.sign_in.failed' and at > now() - interval '15 minutes') as sign_in_failed,
        (select count(*) from audit_log where action = 'auth.sign_in' and at > now() - interval '15 minutes') as sign_ins
    `)) as unknown as Record<string, string | number>[])[0] ?? {}
    : {};
  const n = (k: string) => Number(rows[k] ?? 0);
  const b = await backup();
  const move = (await getInstance().catch(() => null))?.storageMove;
  const gauges: Gauge[] = [
    { name: 'werft_db_up', help: 'Database reachable (1) or not (0)', values: [{ value: up }] },
    { name: 'werft_db_latency_seconds', help: 'Duration of a trivial database query', values: [{ value: Math.round(latency * 10000) / 10000 }] },
    { name: 'werft_users', help: 'Accounts', values: [{ value: n('users') }] },
    { name: 'werft_workspaces', help: 'Active workspaces', values: [{ value: n('workspaces') }] },
    { name: 'werft_projects', help: 'Projects not in the trash', values: [{ value: n('projects') }] },
    { name: 'werft_sessions_active', help: 'Valid sessions', values: [{ value: n('sessions') }] },
    { name: 'werft_jobs', help: 'Background jobs by state', values: [{ labels: { state: 'pending' }, value: n('jobs_pending') }, { labels: { state: 'overdue' }, value: n('jobs_overdue') }, { labels: { state: 'failed' }, value: n('jobs_failed') }] },
    { name: 'werft_sign_ins_15m', help: 'Sign-ins in the last 15 minutes by result', values: [{ labels: { result: 'ok' }, value: n('sign_ins') }, { labels: { result: 'failed' }, value: n('sign_in_failed') }] },
    { name: 'werft_backup_state', help: 'Backup state from WERFT_BACKUP_STATUS_FILE (1 for the current state)', values: (['ok', 'stale', 'failed', 'invalid', 'unmonitored'] as const).map((s) => ({ labels: { state: s }, value: b.state === s ? 1 : 0 })) },
    { name: 'werft_backup_last_timestamp_seconds', help: 'Time of the last reported backup (0 = unknown)', values: [{ value: b.at ? Math.floor(Date.parse(b.at) / 1000) : 0 }] },
    { name: 'werft_storage_move_running', help: 'Files are being moved between storages', values: [{ value: move?.state === 'running' ? 1 : 0 }] },
  ];
  cache = { at: Date.now(), gauges };
  return gauges;
}

export async function metricsText(): Promise<string> {
  return render([
    { name: 'werft_build_info', help: 'Version of this process', values: [{ labels: { version: config.version }, value: 1 }] },
    { name: 'werft_draining', help: 'Process is shutting down and reports not ready', values: [{ value: isDraining() ? 1 : 0 }] },
    { name: 'werft_websocket_connections', help: 'Open WebSocket connections of this process', values: [{ value: connectionCount() }] },
    ...(await dbGauges()),
  ]);
}
