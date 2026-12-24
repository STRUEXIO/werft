import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { FolderMoveResult, moveIntoFolderInput } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { ctxSees, emitAccessChanged, retagEvents, stageOf } from '../access/service.js';
import { assertArea } from '../areas/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { emitFile, emitFolder, folderArea, movedTree } from './service.js';
import * as repo from './repository.js';

type Input = z.infer<typeof moveIntoFolderInput>;
type Ctx = ProjectCtx & { role: string };
const changed = () => unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');

async function privateTarget(tx: Tx, ctx: Ctx, areaId: string | null, folderIds: string[], fileIds: string[]) {
  if (!areaId) return;
  const [area] = await tx.select().from(schema.area).where(and(eq(schema.area.projectId, ctx.projectId), eq(schema.area.id, areaId)));
  if (area?.visibility !== 'private') return;
  const reject = () => unprocessable('Dateien und Ordner mit Inhalten anderer können nicht in deinen privaten Bereich.');
  if (folderIds.length) {
    const [foreign] = await tx.select({ id: schema.folder.id }).from(schema.folder).where(and(eq(schema.folder.projectId, ctx.projectId), inArray(schema.folder.id, folderIds), sql`${schema.folder.createdBy} is distinct from ${area.ownerId}`)).limit(1);
    if (foreign) throw reject();
  }
  if (!fileIds.length) return;
  const [file] = await tx.select({ id: schema.file.id }).from(schema.file).where(and(eq(schema.file.projectId, ctx.projectId), inArray(schema.file.id, fileIds), sql`${schema.file.createdBy} is distinct from ${area.ownerId}`)).limit(1);
  const [version] = await tx.select({ id: schema.fileVersion.id }).from(schema.fileVersion).where(and(eq(schema.fileVersion.projectId, ctx.projectId), inArray(schema.fileVersion.fileId, fileIds), sql`${schema.fileVersion.uploaderId} is distinct from ${area.ownerId}`)).limit(1);
  const [comment] = await tx.select({ id: schema.fileComment.id }).from(schema.fileComment).where(and(eq(schema.fileComment.projectId, ctx.projectId), inArray(schema.fileComment.fileId, fileIds), sql`${schema.fileComment.authorId} is distinct from ${area.ownerId}`)).limit(1);
  if (file || version || comment) throw reject();
}

/** A move and its undo use the same checked operation. Nothing is renamed, merged or replaced. */
export async function moveIntoFolder(ctx: Ctx, kind: 'file' | 'folder', id: string, input: Input) {
  const before = kind === 'file' ? await repo.getFile(db, ctx.projectId, id) : await repo.getFolder(db, ctx.projectId, id);
  if (!before || ('deletedAt' in before && before.deletedAt)) throw notFound();
  const sourceArea = 'folderId' in before ? (before.folderId ? (await repo.getFolder(db, ctx.projectId, before.folderId))?.areaId ?? null : null) : before.areaId;
  if (!ctxSees(ctx, sourceArea)) throw notFound();
  if (ctx.role === 'guest' || ctx.access?.guest || stageOf(ctx.access) !== 'edit') throw forbidden();
  return runOperation<FolderMoveResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: `${kind}.folder-move`, request: { id, ...input } }, 200, async tx => {
    await repo.lockTree(tx, ctx.projectId);
    // Non-key locks serialize edits without conflicting with comment foreign-key checks.
    const [row] = kind === 'file'
      ? await tx.select().from(schema.file).where(and(eq(schema.file.projectId, ctx.projectId), eq(schema.file.id, id))).for('no key update')
      : await tx.select().from(schema.folder).where(and(eq(schema.folder.projectId, ctx.projectId), eq(schema.folder.id, id))).for('no key update');
    if (!row || ('deletedAt' in row && row.deletedAt)) throw notFound();
    const oldFolder = 'folderId' in row ? row.folderId : row.parentId;
    const oldArea = 'folderId' in row ? await folderArea(tx, row.folderId) : row.areaId;
    if (!ctxSees(ctx, oldArea)) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict('folderId' in row ? await repo.fileDto(tx, ctx.projectId, id, ctx.access, ctx.actor.id) : repo.toFolderDto(row));
    if (oldFolder !== input.sourceFolderId || oldArea !== input.sourceAreaId) throw changed();
    const target = input.folderId ? await repo.getFolder(tx, ctx.projectId, input.folderId) : null;
    if ((input.folderId && !target) || !ctxSees(ctx, target?.areaId ?? input.targetAreaId)) throw notFound();
    if (target && (target.version !== input.targetVersion || target.areaId !== input.targetAreaId)) throw changed();
    const areaId = target?.areaId ?? input.targetAreaId;
    if (kind === 'file' && !target && areaId !== null) throw changed();
    await assertArea(tx, ctx, areaId);
    const all = await repo.folders(tx, ctx.projectId);
    if (kind === 'folder') {
      const byId = new Map(all.map(f => [f.id, f]));
      for (let at = input.folderId; at; at = byId.get(at)?.parentId ?? null) if (at === id) throw unprocessable('Ein Ordner kann nicht in sich selbst liegen.');
    }
    if (oldFolder === input.folderId && oldArea === areaId) return {id,version:row.version,folderId:oldFolder,areaId};
    if (kind === 'file') {
      if (await repo.sameName(tx, ctx.projectId, input.folderId, row.name, id)) throw unprocessable(`Dort gibt es schon eine Datei „${row.name}“.`, { name: ['vorhanden'] });
      if (oldArea !== areaId) await privateTarget(tx, ctx, areaId, [], [id]);
      await tx.update(schema.file).set({ folderId: input.folderId, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.file.id, id));
      if (oldArea !== areaId) await retagEvents(tx, ctx.projectId, [id], areaId, true);
      const result = (await repo.fileDto(tx, ctx.projectId, id))!;
      await emitFile(tx, ctx, input.opId, {...result,taskIds:[]});
      await emitAccessChanged(tx,ctx,input.opId);
      return {id,version:result.version,folderId:input.folderId,areaId};
    }
    const [duplicate] = await tx.select({ id: schema.folder.id }).from(schema.folder).where(and(eq(schema.folder.projectId, ctx.projectId), input.folderId ? eq(schema.folder.parentId, input.folderId) : isNull(schema.folder.parentId), areaId ? eq(schema.folder.areaId, areaId) : isNull(schema.folder.areaId), sql`lower(${schema.folder.name}) = lower(${row.name})`, sql`${schema.folder.id} <> ${id}`)).limit(1);
    if (duplicate) throw unprocessable(`Dort gibt es schon einen Ordner „${row.name}“.`);
    const ids = [id];
    for (let i = 0; i < ids.length; i++) for (const f of all) if (f.parentId === ids[i]) ids.push(f.id);
    if (all.some(f => ids.includes(f.id) && !ctxSees(ctx, f.areaId))) throw notFound();
    const files = await tx.select({ id: schema.file.id }).from(schema.file).where(and(eq(schema.file.projectId, ctx.projectId), inArray(schema.file.folderId, ids)));
    if (oldArea !== areaId) await privateTarget(tx, ctx, areaId, ids, files.map(f => f.id));
    const [updated] = await tx.update(schema.folder).set({ parentId: input.folderId, areaId, version: row.version + 1 }).where(eq(schema.folder.id, id)).returning();
    const result = repo.toFolderDto(updated!);
    await emitFolder(tx, ctx, input.opId, result);
    if (oldArea !== areaId) await movedTree(tx, ctx, input.opId, id, result.areaId);
    return {id,version:result.version,folderId:input.folderId,areaId:result.areaId};
  });
}
