import { deliverySubjects, effectiveDeliveryDays, serverDeliveryDays } from '../../platform/deliveries.js';
import { storageBackendDto } from './storageBackend.js';
import { statfs, readFile } from 'node:fs/promises';
import { isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FORM_UPLOAD_MAX_BYTES, FORM_UPLOAD_PER_FIELD, FORM_UPLOAD_TYPES, type InstanceLimits, type limitsInput, type StorageDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import { unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { effectiveAuditDays, serverAuditDays, effectiveTrashDays, effectiveUploadMb, nextTrashGuards, serverUploadMb, trashGuards } from '../../platform/limits.js';
import { maxBytes as previewMaxBytes } from '../../platform/office.js';
import { runOperation } from '../../platform/ops.js';
import type { SessionUser } from '../../app/context.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { COVER_MAX_BYTES } from '../tasks/cover.js';
import { getInstance } from './repository.js';
import { loadRuntimeSettings } from './runtime.js';

/**
 * 0.154 (ADR 0156): „Dateien und Speicher“, „Allgemeines“ und „Betrieb“ der Administration – eine validierte Quelle
 * für wirksame Grenzen mit Herkunft (Server/Instanz). Nur technische Metadaten, keine Inhalte. Unbekanntes (Proxy-
 * Grenze, freier Speicher ohne verlässliche Abfrage, Sicherung ohne Anbindung) wird als unbekannt gezeigt.
 */
const MB = 1024 * 1024;
const num = (v: unknown) => Number(v ?? 0);

async function usage() {
  const { file, fileVersion, attachment, docAsset } = schema;
  const [v] = await db
    .select({
      files: sql<number>`count(distinct ${file.id})::int`,
      versions: sql<number>`count(${fileVersion.id})::int`,
      current: sql<string>`coalesce(sum(${fileVersion.size}) filter (where ${fileVersion.id} = ${file.currentVersionId} and ${file.deletedAt} is null), 0)`,
      older: sql<string>`coalesce(sum(${fileVersion.size}) filter (where ${fileVersion.id} <> ${file.currentVersionId} and ${file.deletedAt} is null), 0)`,
      trash: sql<string>`coalesce(sum(${fileVersion.size}) filter (where ${file.deletedAt} is not null), 0)`,
    })
    .from(fileVersion)
    .innerJoin(file, sql`${file.id} = ${fileVersion.fileId}`);
  const [a] = await db.select({ b: sql<string>`coalesce(sum(${attachment.size}), 0)` }).from(attachment);
  const [d] = await db.select({ b: sql<string>`coalesce(sum(${docAsset.size}), 0)` }).from(docAsset);
  return { files: v?.files ?? 0, versions: v?.versions ?? 0, currentBytes: num(v?.current), olderBytes: num(v?.older), trashBytes: num(v?.trash), attachmentsBytes: num(a?.b) + num((await db.select({ b: sql<string>`coalesce(sum(${schema.talkAttachment.size}), 0)` }).from(schema.talkAttachment))[0]?.b), pageAssetsBytes: num(d?.b) };
}

async function inTrash() {
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const n = sql<number>`count(*)::int`;
  return {
    files: await count(db.select({ n }).from(schema.file).where(isNotNull(schema.file.deletedAt))),
    attachments: await count(db.select({ n }).from(schema.attachment).where(isNotNull(schema.attachment.deletedAt))),
    pages: await count(db.select({ n }).from(schema.docPage).where(isNotNull(schema.docPage.archivedAt))),
    projects: await count(db.select({ n }).from(schema.project).where(isNotNull(schema.project.trashedAt))),
  };
}

async function disk(): Promise<StorageDto['disk']> {
  try {
    const s = await statfs(config.dataDir);
    const free = s.bavail * s.bsize,
      total = s.blocks * s.bsize;
    return Number.isFinite(free) && total > 0 ? { freeBytes: free, totalBytes: total } : null;
  } catch {
    return null;
  }
}

/**
 * Sicherung: nur aus einer echten Anbindung. `WERFT_BACKUP_STATUS_FILE` zeigt auf eine JSON-Datei des Sicherungsjobs
 * (`{ "ok": true, "at": "2026-10-31T02:00:00Z", "detail": "restic snapshot 1a2b" }`). Fehlt sie: „nicht überwacht“.
 * 0.156.2 (R156-03): Das ganze Schema wird geprüft. Grün nur bei booleschem `ok: true` und gültigem `at`, das höchstens
 * 36 h alt und höchstens 5 Minuten in der Zukunft liegt (Uhrtoleranz). Alles andere zeigt „ungültig“ oder „fehlgeschlagen“,
 * nie eine erfolgreiche Sicherung. Eine Statusdatei belegt keine geprüfte Wiederherstellung.
 */
export const BACKUP_STALE_MS = 36 * 3600_000;
export const BACKUP_CLOCK_SKEW_MS = 5 * 60_000;
const backupSchema = z
  .object({
    ok: z.boolean(),
    at: z.string().refine((v) => /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))),
    detail: z.string().optional(),
  });

export function backupState(raw: string, now = Date.now()): StorageDto['backup'] {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return { state: 'invalid', at: null, detail: 'Statusdatei der Sicherung ist kein gültiges JSON.' };
  }
  const r = backupSchema.safeParse(j);
  if (!r.success) return { state: 'invalid', at: null, detail: 'Statusdatei der Sicherung hat nicht die erwartete Form ({ ok: true|false, at: Zeitpunkt }).' };
  const at = new Date(r.data.at).toISOString();
  const detail = r.data.detail ? r.data.detail.slice(0, 200) : null;
  const t = Date.parse(at);
  if (t - now > BACKUP_CLOCK_SKEW_MS) return { state: 'invalid', at, detail: 'Zeitpunkt der Sicherung liegt in der Zukunft – Uhr des Sicherungsjobs prüfen.' };
  if (!r.data.ok) return { state: 'failed', at, detail };
  return { state: now - t > BACKUP_STALE_MS ? 'stale' : 'ok', at, detail };
}

export async function backup(): Promise<StorageDto['backup']> {
  const p = process.env.WERFT_BACKUP_STATUS_FILE;
  if (!p) return { state: 'unmonitored', at: null, detail: null };
  try {
    return backupState(await readFile(p, 'utf8'));
  } catch {
    return { state: 'failed', at: null, detail: 'Statusdatei der Sicherung nicht lesbar.' };
  }
}

/** längste laufende Zusage: „N Tage gelten noch bis …“ (bei gleicher Länge die späteste) */
function protection(l: InstanceLimits) {
  const eff = effectiveTrashDays(Date.now(), l);
  const g = trashGuards(l).filter((x) => x.days === eff && eff > (l.trashDays ?? config.trashDays));
  return g.length ? { protectedDays: eff, protectedUntil: g[g.length - 1]!.until } : { protectedDays: null, protectedUntil: null };
}

export async function storageDto(): Promise<StorageDto> {
  const row = await getInstance();
  const l: InstanceLimits = row?.limits ?? {};
  const upload = effectiveUploadMb();
  return {
    version: row?.version ?? 0,
    timeZone: { value: config.timeZone, origin: 'server' },
    upload: { effectiveMb: upload, serverMb: serverUploadMb(), instanceMb: l.maxUploadMb ?? null, origin: l.maxUploadMb && l.maxUploadMb < serverUploadMb() ? 'instance' : 'server', proxyKnown: false },
    paths: [
      { key: 'files', maxMb: upload },
      { key: 'versions', maxMb: upload },
      { key: 'attachments', maxMb: upload },
      { key: 'forms', maxMb: FORM_UPLOAD_MAX_BYTES / MB, note: `${FORM_UPLOAD_PER_FIELD} je Feld` },
      { key: 'cover', maxMb: Math.round((COVER_MAX_BYTES / MB) * 10) / 10 },
      { key: 'docsImport', maxMb: 10 },
    ],
    forms: { perFileMb: FORM_UPLOAD_MAX_BYTES / MB, perField: FORM_UPLOAD_PER_FIELD, types: [...FORM_UPLOAD_TYPES] },
    preview: {
      enabled: process.env.WERFT_OFFICE_PREVIEW !== 'off',
      maxMb: previewMaxBytes() / MB,
      maxPages: Number(process.env.WERFT_PREVIEW_MAX_PAGES ?? 300),
      timeoutS: Number(process.env.WERFT_PREVIEW_TIMEOUT_S ?? 60),
      origin: 'server',
    },
    usage: await usage(),
    disk: await disk(),
    backend: (() => {
      const a = storageBackendDto(row).active;
      return a.kind === 's3' ? { kind: 's3' as const, endpoint: new URL(a.endpoint).host, bucket: a.bucket } : { kind: 'volume' as const };
    })(),
    retention: {
      serverDays: config.trashDays,
      instanceDays: l.trashDays ?? null,
      effectiveDays: effectiveTrashDays(),
      origin: l.trashDays ? 'instance' : 'server',
      ...protection(l),
      inTrash: await inTrash(),
    },
    shares: { defaultDays: l.shareDefaultDays ?? null, maxDays: l.shareMaxDays ?? null },
    audit: { serverDays: serverAuditDays(), instanceDays: l.auditDays ?? null, effectiveDays: effectiveAuditDays(l), entries: (await db.select({ n: sql<number>`count(*)::int` }).from(schema.auditLog))[0]?.n ?? 0 },
    deliveries: { serverDays: serverDeliveryDays(), instanceDays: l.deliveryDays ?? null, effectiveDays: effectiveDeliveryDays(l), entries: (await db.select({ n: sql<number>`count(*)::int` }).from(schema.deliveryLog))[0]?.n ?? 0, subjects: deliverySubjects(l).value, subjectsSource: deliverySubjects(l).source },
    comments: { taskReply: l.commentTaskReply ?? null },
    backup: await backup(),
  };
}

/**
 * Grenzen speichern (Instanz-Admin): nur senken, nie über die Servervorgabe; Standardlaufzeit ≤ Höchstlaufzeit.
 * Verkürzte Papierkorbfrist löscht nicht sofort (siehe `effectiveTrashDays`). Änderung im Operationsprotokoll.
 */
export async function saveLimits(user: SessionUser, input: z.infer<typeof limitsInput>) {
  requireInstanceAdmin(user);
  const l = input.limits;
  if (l.maxUploadMb && l.maxUploadMb > serverUploadMb()) throw unprocessable(`Die Servervorgabe erlaubt höchstens ${serverUploadMb()} MB – höher geht nur über die Serverkonfiguration.`, { maxUploadMb: ['zu hoch'] });
  if (l.shareDefaultDays && l.shareMaxDays && l.shareDefaultDays > l.shareMaxDays) throw unprocessable('Die Standardlaufzeit darf nicht länger als die längste Laufzeit sein.', { shareDefaultDays: ['zu lang'] });
  const result = await runOperation({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'instance.limits', request: input }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    const version = row?.version ?? 0;
    if (input.expectedVersion !== version) throw versionConflict(await storageDto());
    const before: InstanceLimits = row?.limits ?? {};
    const next: InstanceLimits = { ...before, ...l };
    for (const k of Object.keys(next) as (keyof InstanceLimits)[]) if (next[k] === null) delete next[k];
    // R156-02: Zusagen beim Verkürzen gehen nie verloren – auch nicht bei weiteren Änderungen oder anderen Feldern
    const guards = nextTrashGuards(before, next);
    delete next.trashPrevDays;
    delete next.trashChangedAt;
    if (guards.length) next.trashGuards = guards;
    else delete next.trashGuards;
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, limits: next, version: version + 1 })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { limits: next, version: version + 1 } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return { ok: true as const };
  });
  await loadRuntimeSettings();
  return { ...result, body: await storageDto() };
}

