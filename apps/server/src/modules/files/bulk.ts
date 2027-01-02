import { shortcut } from './link.js';
import { createHash } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { zipSync, type Zippable } from 'fflate';
import type { BulkMovePreviewDto, BulkResultDto } from '@werft/contracts';
import { AppError, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as storage from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { touchActivity } from '../projects/repository.js';
import { areaCondition, ctxSees, emitAccessChanged, newReaders, retagEvents, type Access } from '../access/service.js';
import type { ProjectCtx as BaseCtx } from '../tasks/service.js';
import * as repo from './repository.js';

/**
 * 0.153 (ADR 0155): Collect actions of the filing - Move to a folder, Trash (with return), ZIP. Each file is
 * checked (visible, not in the Trash); the result is named "n moved, m not changed" and skipped with reason.
 * Repeat the same operation = same result. Name equality in the target never silently becomes a version: the
 * file gets a free name (in the preview).
 */
type Ctx = BaseCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { file, folder, fileVersion } = schema;
const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
export const BULK_MAX = 500;
export const ZIP_MAX_BYTES = 200 * 1024 * 1024;

const lc = (s: string) => s.toLocaleLowerCase('de');
function freeName(name: string, taken: Set<string>): string | null {
  if (!taken.has(lc(name))) return null;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; n < 1000; n++) if (!taken.has(lc(`${base} (${n})${ext}`))) return `${base} (${n})${ext}`;
  return `${base} (${Date.now()})${ext}`;
}

async function visibleFiles(q: Q, ctx: Ctx, ids: string[], trashed = false) {
  return q
    .select({ f: file, areaId: fileArea })
    .from(file)
    .where(and(eq(file.projectId, ctx.projectId), inArray(file.id, ids), trashed ? isNotNull(file.deletedAt) : isNull(file.deletedAt), areaCondition(ctx.access, fileArea)));
}

async function movePlan(q: Q, ctx: Ctx, fileIds: string[], folderId: string | null) {
  const target = folderId ? await repo.getFolder(q, ctx.projectId, folderId) : null;
  if ((folderId && !target) || !ctxSees(ctx, target?.areaId ?? null)) throw unprocessable('Diesen Ordner gibt es in diesem Projekt nicht.', { folderId: ['unbekannt'] });
  const ids = [...new Set(fileIds)];
  const rows = await visibleFiles(q, ctx, ids);
  const found = new Set(rows.map((r) => r.f.id));
  const skipped = ids.filter((id) => !found.has(id)).map((id) => ({ id, reason: 'gone' as const }));
  const unchanged = rows.filter((r) => r.f.folderId === folderId).map((r) => r.f.id);
  const moving = rows.filter((r) => r.f.folderId !== folderId).sort((a, b) => a.f.name.localeCompare(b.f.name, 'de'));
  const taken = new Set(
    (await q.select({ name: file.name }).from(file).where(and(eq(file.projectId, ctx.projectId), folderId ? eq(file.folderId, folderId) : isNull(file.folderId), isNull(file.deletedAt)))).map((x) => lc(x.name)),
  );
  const files = moving.map((r) => {
    const newName = freeName(r.f.name, taken);
    taken.add(lc(newName ?? r.f.name));
    return { id: r.f.id, name: r.f.name, newName, fromArea: (r.areaId as string | null) ?? null };
  });
  const toArea = target?.areaId ?? null;
  const fromAreas = [...new Set(files.map((f) => f.fromArea))].filter((a) => a !== toArea);
  const readers = fromAreas.length ? await newReaders(q, ctx.projectId, fromAreas, ctx.projectId, toArea) : [];
  const preview: BulkMovePreviewDto = {
    move: files.map(({ id, name, newName }) => ({ id, name, newName })),
    unchanged: unchanged.length,
    skipped,
    targetPath: await pathOf(q, ctx.projectId, folderId),
    wider: readers.length > 0,
    newReaders: readers.length,
    planKey: '',
  };
  preview.planKey = createHash('sha256').update(JSON.stringify({ ...preview, planKey: '', readers, folderId })).digest('hex').slice(0, 32);
  return { preview, files, toArea };
}

async function pathOf(q: Q, projectId: string, folderId: string | null): Promise<string[]> {
  const out: string[] = [];
  for (let id = folderId, guard = 0; id && guard < 64; guard++) {
    const f = await repo.getFolder(q, projectId, id);
    if (!f) break;
    out.unshift(f.name);
    id = f.parentId;
  }
  return out;
}

export async function previewMove(ctx: Ctx, input: { fileIds: string[]; folderId: string | null }) {
  return (await movePlan(db, ctx, input.fileIds, input.folderId)).preview;
}

export async function moveFiles(ctx: Ctx, input: { opId: string; fileIds: string[]; folderId: string | null; allowWider?: boolean; expectedPlan?: string }) {
  const { opId, ...request } = input;
  return runOperation<BulkResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.bulkmove', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    await tx.select({ id: file.id }).from(file).where(and(eq(file.projectId, ctx.projectId), inArray(file.id, input.fileIds))).for('update');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${ctx.projectId}/${input.folderId ?? '-'}/bulk`}))`);
    const p = await movePlan(tx, ctx, input.fileIds, input.folderId);
    if (input.expectedPlan && input.expectedPlan !== p.preview.planKey) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: p.preview });
    if (p.preview.wider && !input.allowWider) throw unprocessable(`Im Zielordner sehen ${p.preview.newReaders === 1 ? 'eine weitere Person' : `${p.preview.newReaders} weitere Personen`} diese Dateien. Bitte ausdrücklich bestätigen.`, { allowWider: ['bestätigen'] });
    const renamed: { id: string; newName: string }[] = [];
    for (const f of p.files) {
      await tx
        .update(file)
        .set({ folderId: input.folderId, name: f.newName ?? f.name, version: sql`${file.version} + 1`, updatedAt: new Date() })
        .where(eq(file.id, f.id));
      if (f.newName) renamed.push({ id: f.id, newName: f.newName });
    }
    const movedIds = p.files.map((f) => f.id);
    if (movedIds.length) {
      const changedArea = p.files.filter((f) => f.fromArea !== p.toArea).map((f) => f.id);
      if (changedArea.length) {
        await retagEvents(tx, ctx.projectId, changedArea, p.toArea);
        await emitAccessChanged(tx, ctx, opId);
      }
      for (const [i, d] of (await repo.fileDtos(tx, await tx.select().from(file).where(inArray(file.id, movedIds)), ctx.access)).entries()) {
        await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'file.changed', actorId: ctx.actor.id, opId, entityId: d.id, payload: d, area: p.toArea, ...(i === 0 ? { meta: { action: 'files-moved', name: String(movedIds.length) } } : {}) });
      }
      await touchActivity(tx, ctx.projectId);
    }
    return { changed: movedIds.length, unchanged: p.preview.unchanged, skipped: p.preview.skipped, renamed };
  });
}

/** Into the trash or back (return of the collection action). */
export async function trashFiles(ctx: Ctx, input: { opId: string; fileIds: string[]; restore?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<BulkResultDto & { bytes: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: input.restore ? 'file.bulkrestore' : 'file.bulktrash', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const ids = [...new Set(input.fileIds)];
    await tx.select({ id: file.id }).from(file).where(and(eq(file.projectId, ctx.projectId), inArray(file.id, ids))).for('update');
    const live = await visibleFiles(tx, ctx, ids, false);
    const dead = await visibleFiles(tx, ctx, ids, true);
    const target = input.restore ? dead : live;
    const already = input.restore ? live : dead;
    const known = new Set([...live, ...dead].map((r) => r.f.id));
    const skipped = ids.filter((id) => !known.has(id)).map((id) => ({ id, reason: 'gone' as const }));
    const sizes = target.length ? await tx.select({ size: fileVersion.size }).from(fileVersion).innerJoin(file, eq(file.currentVersionId, fileVersion.id)).where(inArray(file.id, target.map((r) => r.f.id))) : [];
    for (const r of target) {
      let name = r.f.name;
      let folderId = r.f.folderId;
      if (input.restore) {
        if (folderId && !(await repo.getFolder(tx, ctx.projectId, folderId))) folderId = null;
        for (let i = 2; await repo.sameName(tx, ctx.projectId, folderId, name, r.f.id); i++) {
          const dot = r.f.name.lastIndexOf('.');
          name = dot > 0 ? `${r.f.name.slice(0, dot)} (${i})${r.f.name.slice(dot)}` : `${r.f.name} (${i})`;
        }
      }
      await tx
        .update(file)
        .set({ deletedAt: input.restore ? null : new Date(), name, folderId, version: sql`${file.version} + 1`, updatedAt: new Date() })
        .where(eq(file.id, r.f.id));
    }
    if (target.length) {
      for (const [i, d] of (await repo.fileDtos(tx, await tx.select().from(file).where(inArray(file.id, target.map((r) => r.f.id))), ctx.access)).entries()) {
        const area = (target.find((r) => r.f.id === d.id)?.areaId as string | null) ?? null;
        await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'file.changed', actorId: ctx.actor.id, opId, entityId: d.id, payload: d, area, ...(i === 0 && !input.restore ? { meta: { action: 'files-deleted', name: String(target.length) } } : {}) });
      }
      await touchActivity(tx, ctx.projectId);
    }
    return { changed: target.length, unchanged: already.length, skipped, bytes: sizes.reduce((a, b) => a + Number(b.size), 0) };
  });
}

/**
 * ZIP of selection (current versions) with unique paths "folder/subfolder/name". Rights are checked on
 * retrieval (not on selection) - who sees nothing now, does not get it.
 */
export async function zipFiles(ctx: Ctx, fileIds: string[]): Promise<{ name: string; zip: Uint8Array; skipped: number }> {
  const ids = [...new Set(fileIds)].slice(0, BULK_MAX);
  const rows = await db
    .select({ f: file, v: fileVersion })
    .from(file)
    .innerJoin(fileVersion, eq(fileVersion.id, file.currentVersionId))
    .where(and(eq(file.projectId, ctx.projectId), inArray(file.id, ids), isNull(file.deletedAt), areaCondition(ctx.access, fileArea)));
  if (!rows.length) throw notFound('Keine dieser Dateien ist (noch) verfügbar.');
  const total = rows.reduce((a, r) => a + Number(r.v.size), 0);
  if (total > ZIP_MAX_BYTES) throw unprocessable('Die Auswahl ist zu groß für ein ZIP (höchstens 200 MB). Bitte weniger Dateien wählen.');
  const folders = new Map((await repo.folders(db, ctx.projectId, ctx.access)).map((f) => [f.id, f]));
  const pathOfFolder = (id: string | null) => {
    const out: string[] = [];
    for (let x = id, g = 0; x && g < 64; g++) {
      const f = folders.get(x);
      if (!f) break;
      out.unshift(f.name.replace(/[\\/:*?"<>|]/g, '_'));
      x = f.parentId;
    }
    return out;
  };
  const protect = await repo.protectedShortcuts(db, rows.map(r => r.v.remote));
  const zip: Zippable = {};
  const used = new Set<string>();
  for (const r of rows) {
    const dir = pathOfFolder(r.f.folderId).join('/');
    // ADR 0363: a linked external file goes in as its shortcut (`.url`), never as a file of that type
    const label = protect(r.v.remote);
    const local = label ? repo.internalShortcut(ctx.projectId, r.f.id, label) : null;
    const base = local ? `${local.name}.url` : r.v.remote && !/\.url$/i.test(r.f.name) ? `${r.f.name}.url` : r.f.name;
    let name = base.replace(/[\\/:*?"<>|]/g, '_');
    let full = dir ? `${dir}/${name}` : name;
    for (let n = 2; used.has(lc(full)); n++) {
      const dot = base.lastIndexOf('.');
      name = dot > 0 ? `${base.slice(0, dot)} (${n})${base.slice(dot)}` : `${base} (${n})`;
      full = dir ? `${dir}/${name}` : name;
    }
    used.add(lc(full));
    if (local) {
      zip[full] = [Buffer.from(shortcut(local.url)), { level: 0 }];
      continue;
    }
    const opened = await storage.open(r.v.storageKey);
    const chunks: Uint8Array[] = [];
    const reader = (opened.stream as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    zip[full] = [Buffer.concat(chunks), { level: 0 }];
  }
  return { name: 'Dateien.zip', zip: zipSync(zip), skipped: ids.length - rows.length };
}
