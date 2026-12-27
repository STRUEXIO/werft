import { descriptionImageId, INLINE_IMAGE_TYPES, type DescriptionNode } from '@werft/domain';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { AttachmentDto } from '@werft/contracts';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { registerJob } from '../../platform/jobs.js';
import { runOperation } from '../../platform/ops.js';
import { follow } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { areaOfTask, markContent, type ProjectCtx } from '../tasks/service.js';
import * as taskRepo from '../tasks/repository.js';

const { attachment, task } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

// Migration 0205 removes the public rows before deleting the original draft files.
registerJob('attachment.cleanupDraft', async payload => {
  const { key } = payload as { key: string };
  if (!/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(key)) throw Error('Invalid draft storage key');
  const [reference] = await db.select({ id: attachment.id }).from(attachment).where(eq(attachment.storageKey, key)).limit(1);
  if (!reference) await files.remove(key);
});

export function toDto(r: typeof attachment.$inferSelect): AttachmentDto {
  return { id: r.id, projectId: r.projectId, taskId: r.taskId, uploaderId: r.uploaderId, name: r.name, mime: r.mime, size: r.size, createdAt: r.createdAt.toISOString() };
}

/** Clean up filename: no paths, no control characters, maximum 200 characters */
export function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return cleaned || 'Datei';
}

/** Update counters on the task (without new version – attachments are not editing the task) */
async function emitTaskCounts(tx: Tx, ctx: ProjectCtx, opId: string, taskId: string) {
  const dto = await taskRepo.getTaskDto(tx, ctx.projectId, taskId);
  if (dto) await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'task.changed', actorId: ctx.actor.id, opId, entityId: taskId, payload: dto, area: await areaOfTask(tx, taskId), task: taskId });
}

export async function list(projectId: string, taskId: string): Promise<AttachmentDto[]> {
  const rows = await db
    .select()
    .from(attachment)
    .where(and(eq(attachment.projectId, projectId), eq(attachment.taskId, taskId), isNull(attachment.deletedAt)))
    .orderBy(asc(attachment.createdAt), asc(attachment.id));
  return rows.map(toDto);
}

/**
 * Create attachment. The file is already in a temporary file; if the opId is repeated (lost response), the
 * saved result returns and the new transfer is discarded – not a duplicate attachment.
 */
export async function create(ctx: ProjectCtx, taskId: string, input: { opId: string; name: string; mime: string; upload: files.Upload }) {
  const name = cleanName(input.name);
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(input.mime) ? input.mime.toLowerCase() : 'application/octet-stream';
  // ID outside the transaction: if re-used by txRetry, the location remains the same
  const id = randomUUID();
  const storageKey = `${ctx.workspaceId}/${id}`;
  let used = false;
  try {
    const r = await runOperation<AttachmentDto>(
      { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'attachment.create', request: { taskId, name, mime, size: input.upload.size, sha256: input.upload.sha256 } },
      201,
      async (tx) => {
        const t = await taskRepo.getTaskRow(tx, ctx.projectId, taskId, true);
        if (!t) throw notFound('Diese Aufgabe gibt es nicht mehr.');
        // File first: if the line becomes visible, the file is already there
        if (!used) {
          await files.commit(input.upload.tmpPath, storageKey);
          used = true;
        }
        return insertStored(tx, ctx, input.opId, { id: t.id, title: t.title }, { id, name, mime, size: input.upload.size, sha256: input.upload.sha256, storageKey });
      },
    );
    if (r.replayed) await files.discard(input.upload.tmpPath);
    return r;
  } catch (err) {
    if (used) await files.remove(storageKey);
    else await files.discard(input.upload.tmpPath);
    throw err;
  }
}

/** Enter already file as an attachment – within an ongoing operation (also ADR 0220: Mail response) */
export async function insertStored(tx: Tx, ctx: ProjectCtx, opId: string, t: { id: string; title: string }, f: { id: string; name: string; mime: string; size: number; sha256: string; storageKey: string }): Promise<AttachmentDto> {
  const taskId = t.id;
  const [row] = await tx
    .insert(attachment)
    .values({ id: f.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, uploaderId: ctx.actor.id, name: f.name, mime: f.mime, size: f.size, sha256: f.sha256, storageKey: f.storageKey })
    .returning();
  await follow(tx, ctx.projectId, taskId, [ctx.actor.id]);
  await markContent(tx, taskId);
  const dto = toDto(row!);
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'attachment.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: f.id,
    payload: dto,
    meta: { action: 'attached', taskId, title: t.title, name: f.name },
    area: await areaOfTask(tx, taskId), task: taskId,
  });
  await emitTaskCounts(tx, ctx, opId, taskId);
  await touchActivity(tx, ctx.projectId);
  return dto;
}

export async function getForDownload(projectId: string, id: string) {
  const [row] = await db.select().from(attachment).where(and(eq(attachment.projectId, projectId), eq(attachment.id, id), isNull(attachment.deletedAt)));
  return row ?? null;
}

/** Remove = hide (recoverable); own file or as project manager */
export async function remove(ctx: ProjectCtx & { role: string }, id: string, opId: string, restore = false) {
  return runOperation<AttachmentDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: restore ? 'attachment.restore' : 'attachment.remove', request: { id } },
    200,
    async (tx) => {
      const [row] = await tx.select().from(attachment).where(and(eq(attachment.projectId, ctx.projectId), eq(attachment.id, id))).for('update');
      if (!row) throw notFound();
      if (row.uploaderId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Nur eigene Anhänge oder als Projektleitung.');
      const [t] = await tx.select({ archivedAt: task.archivedAt }).from(task).where(eq(task.id, row.taskId));
      if (!t || t.archivedAt) throw notFound('Diese Aufgabe gibt es nicht mehr.');
      const [updated] = await tx
        .update(attachment)
        .set({ deletedAt: restore ? null : (row.deletedAt ?? new Date()) })
        .where(eq(attachment.id, id))
        .returning();
      const dto = toDto(updated!);
      if (!!row.deletedAt !== !restore) await markContent(tx, row.taskId);
      await emitEvent(tx, {
        scope: scopeOf(ctx.projectId),
        workspaceId: ctx.workspaceId,
        type: restore ? 'attachment.changed' : 'attachment.removed',
        actorId: ctx.actor.id,
        opId,
        entityId: id,
        payload: restore ? dto : { id, taskId: row.taskId },
        area: await areaOfTask(tx, row.taskId), task: row.taskId,
      });
      await emitTaskCounts(tx, ctx, opId, row.taskId);
      return dto;
    },
  );
}

/**
 * Final clean up (package P10): attachments that have been `days` First the file, then the line - if something
 * breaks, at most a hidden line without a file, never a file without a line remains in stacks, so that a large
 * residue does not block the server.
 */
export async function purgeDeleted(days: number, batch = 200): Promise<number> {
  const rows = await db
    .select({ id: attachment.id, storageKey: attachment.storageKey })
    .from(attachment)
    .where(sql`${attachment.deletedAt} < now() - make_interval(days => ${days})`)
    .limit(batch);
  for (const r of rows) {
    await files.remove(r.storageKey);
    await db.delete(attachment).where(eq(attachment.id, r.id));
  }
  return rows.length;
}

/** Only images of the same task are allowed in the document, and existing deleted references remain editable. */
export async function validateDescriptionImages(tx: Tx, ctx: ProjectCtx, taskId: string, doc: DescriptionNode | null) {
  const ids = new Set<string>();
  const walk = (n: DescriptionNode) => { if (n.type === 'image') { if (!String(n.attrs?.src).startsWith('/api/attachments/')) throw unprocessable('Dieses Bild gehört nicht zur Aufgabe.'); ids.add(descriptionImageId(n.attrs?.src)!); } n.content?.forEach(walk); };
  if (doc) walk(doc);
  for (const id of ids) {
    const [row] = await tx.select({ mime: attachment.mime }).from(attachment).where(and(eq(attachment.id, id), eq(attachment.workspaceId, ctx.workspaceId), eq(attachment.taskId, taskId)));
    if (!row || !(INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime)) throw unprocessable('Dieses Bild gehört nicht zur Aufgabe oder hat kein unterstütztes Format.');
  }
}
