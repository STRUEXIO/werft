/*
 * ADR 0280: choose the file storage in the administration – local volume or S3-compatible. The environment
 * (WERFT_S3_*) wins: then the choice is fixed by the operator. A new target is checked first (write, read, list,
 * delete). Switching is immediate and loses nothing: the new storage receives all writes, the previous one keeps
 * answering reads for files not moved yet, and a background job (one process, resumes after restarts) moves every file.
 * Keys are sealed with the vault and never returned.
 */
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { StorageBackendDto, StorageMove, storageBackendInput, storageTargetSchema } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { checkStorage, configureStorage, moveStoredFiles, type S3Config, type StorageSpec } from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { singleton } from '../../platform/cluster.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { getInstance } from './repository.js';
import { seal, unseal } from './vault.js';

interface Chosen {
  active: StorageSpec;
  previous: StorageSpec | null;
}
type Target = z.infer<typeof storageTargetSchema>;
type Row = Awaited<ReturnType<typeof getInstance>>;

export const chosenOf = (row: Row): Chosen | null => (row?.storage ? unseal<Chosen>(row.storage) : null);
/** called by loadRuntimeSettings in every process */
export const applyStorage = (row: Row) => configureStorage(chosenOf(row));

const kind = (s: StorageSpec) => (s === 'volume' ? 'volume' : 's3') as 'volume' | 's3';
const sameLocation = (a: StorageSpec, b: StorageSpec) =>
  a === 'volume' || b === 'volume' ? a === b : a.endpoint.replace(/\/+$/, '') === b.endpoint.replace(/\/+$/, '') && a.bucket === b.bucket && a.prefix === b.prefix;

export function storageBackendDto(row: Row): StorageBackendDto {
  const chosen = chosenOf(row);
  const s3 = config.s3 ?? (chosen && chosen.active !== 'volume' ? chosen.active : null);
  return {
    version: row?.version ?? 0,
    origin: config.s3 ? 'server' : chosen ? 'instance' : 'default',
    active: s3
      ? { kind: 's3', endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix: s3.prefix, pathStyle: s3.pathStyle, accessKeyId: s3.accessKeyId, hasSecret: !!s3.secretAccessKey }
      : { kind: 'volume' },
    move: config.s3 ? null : (row?.storageMove ?? null),
  };
}

function specOf(target: Target, current: StorageSpec): StorageSpec {
  if (target.kind === 'volume') return 'volume';
  const endpoint = target.endpoint.replace(/\/+$/, '');
  if (endpoint.startsWith('http:') && !target.allowHttp) throw unprocessable('Unverschlüsselte Verbindungen (http) nur ausdrücklich für ein internes Netz erlauben.', { endpoint: ['unverschlüsselt'] });
  const secret = target.secretAccessKey || (current !== 'volume' && current.accessKeyId === target.accessKeyId ? current.secretAccessKey : '');
  if (!secret) throw unprocessable('Bitte den geheimen Zugangsschlüssel eingeben.', { secretAccessKey: ['fehlt'] });
  const spec: S3Config = { endpoint, region: target.region, bucket: target.bucket, prefix: target.prefix.replace(/^\/+|\/+$/g, ''), pathStyle: target.pathStyle, accessKeyId: target.accessKeyId, secretAccessKey: secret };
  return spec;
}

/** Check a target without saving (the stored secret is reused when the key ID matches) */
export async function checkTarget(user: SessionUser, target: Target): Promise<{ ok: boolean; detail: string | null }> {
  requireInstanceAdmin(user);
  const spec = specOf(target, chosenOf(await getInstance())?.active ?? 'volume');
  const detail = await checkStorage(spec);
  return { ok: !detail, detail };
}

export async function saveStorage(user: SessionUser, input: z.infer<typeof storageBackendInput>) {
  requireInstanceAdmin(user);
  if (config.s3) throw unprocessable('Der Dateispeicher ist über die Serverkonfiguration (WERFT_S3_*) festgelegt.');
  const before = chosenOf(await getInstance());
  const current = before?.active ?? 'volume';
  const spec = specOf(input.target, current);
  const moving = !sameLocation(spec, current);
  // check before anything changes – a wrong key never becomes active
  const detail = await checkStorage(spec);
  if (detail) throw unprocessable(`Der Speicher ist nicht nutzbar: ${detail}`, { target: ['nicht nutzbar'] });
  const result = await runOperation({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'instance.storage', request: { ...input, target: { ...input.target, secretAccessKey: undefined } } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    const version = row?.version ?? 0;
    if (input.expectedVersion !== version) throw versionConflict(storageBackendDto(row));
    const chosen = chosenOf(row);
    if (chosen?.previous) throw unprocessable('Es werden noch Dateien in den neuen Speicher übertragen. Bitte warte, bis das abgeschlossen ist.');
    const next: Chosen = { active: spec, previous: moving ? (chosen?.active ?? 'volume') : null };
    const move: StorageMove | null = moving
      ? { state: 'running', from: kind(next.previous!), to: kind(spec), total: 0, copied: 0, skipped: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null, detail: null }
      : (row?.storageMove ?? null);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, storage: seal(next), storageMove: move, version: version + 1 })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { storage: seal(next), storageMove: move, version: version + 1 } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return { ok: true as const };
  });
  applyStorage(await getInstance());
  if (moving) void runStorageMove();
  return { ...result, body: storageBackendDto(await getInstance()) };
}

/** Retry a move that left files behind */
export async function retryStorageMove(user: SessionUser) {
  requireInstanceAdmin(user);
  const row = await getInstance();
  const chosen = chosenOf(row);
  if (!chosen?.previous || !row?.storageMove) throw unprocessable('Es gibt keine Übertragung, die wiederholt werden kann.');
  if (row.storageMove.state !== 'running') await setMove({ ...row.storageMove, state: 'running', finishedAt: null, detail: null });
  void runStorageMove();
  return storageBackendDto(await getInstance());
}

async function setMove(m: StorageMove) {
  await db.update(schema.instanceSettings).set({ storageMove: m }).where(sql`${schema.instanceSettings.id} = 'instance'`);
}

/** Background move (one process at a time; also resumed by the periodic tick after a restart). A call while this
 * process is already moving waits for that run. */
let inFlight: Promise<boolean> | null = null;
export function runStorageMove(): Promise<boolean> {
  inFlight ??= moveOnce().finally(() => (inFlight = null));
  return inFlight;
}
function moveOnce(): Promise<boolean> {
  return singleton('storage-move', async () => {
    const row = await getInstance();
    const chosen = chosenOf(row);
    const m = row?.storageMove;
    if (config.s3 || !chosen?.previous || !m || m.state !== 'running') return;
    let r;
    try {
      r = await moveStoredFiles(chosen.active, chosen.previous, (p) => setMove({ ...m, ...p }));
    } catch (e) {
      await setMove({ ...m, state: 'failed', finishedAt: new Date().toISOString(), detail: e instanceof Error ? e.message.slice(0, 300) : String(e) });
      return;
    }
    if (r.failed) {
      await setMove({ ...m, ...r, state: 'failed', finishedAt: new Date().toISOString(), detail: null });
      return;
    }
    // everything is in the new storage: stop asking the previous one
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
      const now = await getInstance(tx);
      const still = chosenOf(now);
      if (!still?.previous) return;
      await tx
        .update(schema.instanceSettings)
        .set({ storage: seal({ active: still.active, previous: null }), storageMove: { ...m, ...r, state: 'done', finishedAt: new Date().toISOString(), detail: null } })
        .where(sql`${schema.instanceSettings.id} = 'instance'`);
      await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    });
    applyStorage(await getInstance());
  });
}
