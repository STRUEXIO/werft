import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import type { TaskDto } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import * as fileRepo from '../files/repository.js';
import type { ProjectCtx } from './service.js';
import { emitTask as emitTaskChange, reload as reloadTask } from './service.js';
import { task } from './schema.js';
import * as repo from './repository.js';

/** Kleine abgeleitete Vorschaubilder (der Browser verkleinert vor dem Hochladen) – nie das Original je Karte */
export const COVER_MAX_BYTES = 400 * 1024;
const COVER_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;

/** Recurrences can share immutable bytes. Replacing/removing one cover must not break another occurrence. */
async function removeUnusedPreview(key: string) {
  const [used] = await db.select({ id: task.id }).from(task).where(sql`${task.cover}->>'key' = ${key}`).limit(1);
  if (!used) await files.remove(key);
}

/**
 * Projektinsel W03: Titelbild setzen. Quelle ist eine für die Person sichtbare Bilddatei des Projekts (nicht im
 * Papierkorb). Ohne Bild-Bytes werden nur Ausschnitt und Alternativtext geändert (gleiche Quelle). Das alte
 * Vorschaubild wird nach dem Speichern entfernt; die Quelldatei bleibt immer unberührt.
 */
export async function setCover(ctx: ProjectCtx, taskId: string, input: { opId: string; fileId: string; y: number; ratio: number; alt: string; mime: string; upload: files.Upload | null }) {
  const thumbKey = input.upload ? `${ctx.workspaceId}/${randomUUID()}` : null;
  let stored = false;
  let old: string | null = null;
  try {
    if (input.upload) {
      if (!(COVER_TYPES as readonly string[]).includes(input.mime)) throw unprocessable('Als Vorschaubild sind nur WebP, JPEG oder PNG möglich.');
      if (input.upload.size > COVER_MAX_BYTES) throw unprocessable('Das Vorschaubild ist zu groß.');
    }
    const r = await runOperation<TaskDto>(
      { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.cover', request: { taskId, fileId: input.fileId, y: input.y, ratio: input.ratio, alt: input.alt, sha: input.upload?.sha256 ?? null } },
      200,
      async (tx) => {
        const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
        if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
        // Quelle: im Projekt, für diese Person sichtbar, ein Bild, nicht im Papierkorb
        const source = await fileRepo.visibleFile(tx, ctx.projectId, input.fileId, ctx.access);
        if (!source) throw unprocessable('Diese Datei ist nicht (mehr) verfügbar.', { fileId: ['unbekannt'] });
        if (!(INLINE_IMAGE_TYPES as readonly string[]).includes(source.mime)) throw unprocessable('Als Titelbild eignen sich nur Bilder.', { fileId: ['kein Bild'] });
        let key = row.cover?.key ?? null;
        if (thumbKey && input.upload) {
          if (!stored) {
            await files.commit(input.upload.tmpPath, thumbKey);
            stored = true;
          }
          old = key;
          key = thumbKey;
        } else if (!key || row.cover?.fileId !== input.fileId) {
          throw unprocessable('Für ein neues Titelbild fehlt das Vorschaubild.');
        }
        const cover = { fileId: input.fileId, key, y: Math.round(input.y), alt: input.alt, ratio: Math.round(input.ratio * 1000) / 1000, mime: input.upload ? input.mime : (row.cover?.mime ?? 'image/webp'), at: new Date().toISOString() };
        await tx.update(task).set({ cover, version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
        const dto = await reloadTask(tx, ctx, taskId);
        await emitTaskChange(tx, ctx, input.opId, dto, { action: 'updated', fields: ['cover'] });
        return dto;
      },
    );
    if (r.replayed && input.upload) await files.discard(input.upload.tmpPath);
    if (old && old !== thumbKey) await removeUnusedPreview(old).catch(() => {});
    return r;
  } catch (err) {
    if (stored && thumbKey) await files.remove(thumbKey).catch(() => {});
    else if (input.upload) await files.discard(input.upload.tmpPath).catch(() => {});
    throw err;
  }
}

/** Titelbild entfernen – nur Verweis und Vorschaubild, nie die Quelldatei */
export async function removeCover(ctx: ProjectCtx, taskId: string, opId: string) {
  let old: string | null = null;
  const r = await runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.cover.remove', request: { taskId } }, 200, async (tx) => {
    const row = await repo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    old = row.cover?.key ?? null;
    if (!row.cover) return reloadTask(tx, ctx, taskId);
    await tx.update(task).set({ cover: null, version: row.version + 1, updatedAt: new Date() }).where(eq(task.id, taskId));
    const dto = await reloadTask(tx, ctx, taskId);
    await emitTaskChange(tx, ctx, opId, dto, { action: 'updated', fields: ['cover'] });
    return dto;
  });
  if (old && !r.replayed) await removeUnusedPreview(old).catch(() => {});
  return r;
}

/**
 * Vorschaubild ausliefern – nur über die geprüfte Aufgabe (Sichtbarkeit wie die Aufgabe selbst). Liegt die Quelldatei
 * im Papierkorb oder ist sie gelöscht, gibt es kein Bild mehr (keine dauerhaft öffentliche Bildadresse).
 */
export async function coverForServe(projectId: string, taskId: string) {
  const row = await repo.getTaskRow(db, projectId, taskId);
  if (!row?.cover) return null;
  const source = await fileRepo.getFile(db, projectId, row.cover.fileId);
  if (!source || source.deletedAt) return null;
  return { key: row.cover.key, mime: row.cover.mime ?? 'image/webp' };
}
