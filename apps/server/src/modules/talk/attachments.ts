import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { descriptionImageId, descriptionText, INLINE_IMAGE_TYPES, type DescriptionNode } from '@werft/domain';
import type { TalkAttachmentDto } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { cleanName } from '../attachments/service.js';
import type { ProjectCtx } from '../tasks/service.js';

const { talkAttachment: a } = schema;
export type TalkContent = { body: string; bodyDoc?: DescriptionNode | null; attachmentIds?: string[] };
type Kind = 'topic' | 'post' | 'message' | 'journal';
const dto = (r: typeof a.$inferSelect): TalkAttachmentDto => ({ id: r.id, projectId: r.projectId, uploaderId: r.uploaderId, name: r.name, mime: r.mime, size: r.size, createdAt: r.createdAt.toISOString() });

export async function attachmentsFor(q: Tx | typeof db, workspaceId: string, ids: string[]) {
  const result = new Map<string, TalkAttachmentDto[]>();
  if (ids.length) for (const r of await q.select().from(a).where(and(eq(a.workspaceId, workspaceId), inArray(a.targetId, ids), isNull(a.deletedAt))).orderBy(asc(a.createdAt), asc(a.id))) result.set(r.targetId!, [...result.get(r.targetId!) ?? [], dto(r)]);
  return result;
}

/** Sperrt Dateien beim Übergang vom privaten Entwurf zum Beitrag. Keine fremden Entwürfe übernehmen. */
export async function content(tx: Tx, ctx: ProjectCtx, kind: Kind, id: string, input: TalkContent) {
  if (kind === 'message' && input.bodyDoc) throw unprocessable('Der Chat verwendet Klartext.');
  const body = input.bodyDoc ? descriptionText(input.bodyDoc).trim() : input.body.trim();
  const existing = await tx.select().from(a).where(and(eq(a.workspaceId, ctx.workspaceId), eq(a.projectId, ctx.projectId), eq(a.targetId, id), isNull(a.deletedAt)));
  const ids = [...new Set(input.attachmentIds ?? existing.map(r => r.id))];
  if (kind !== 'journal' && !body && !ids.length) throw unprocessable('Bitte etwas schreiben oder eine Datei anhängen.');
  if (body.length > 10000 || ids.length > 30) throw unprocessable('Der Beitrag ist zu groß.');
  const rows = ids.length ? await tx.select().from(a).where(and(eq(a.workspaceId, ctx.workspaceId), eq(a.projectId, ctx.projectId), inArray(a.id, ids), isNull(a.deletedAt))).orderBy(a.id).for('update') : [];
  if (rows.length !== ids.length || rows.some(r => r.targetId ? r.targetId !== id || r.targetKind !== kind : r.uploaderId !== ctx.actor.id)) throw notFound('Dieser Anhang ist nicht verfügbar.');
  const walk = (n: DescriptionNode) => {
    if (n.type === 'image') {
      const image = rows.find(r => r.id === descriptionImageId(n.attrs?.src));
      if (!String(n.attrs?.src).startsWith('/api/talk-attachments/') || !image || !(INLINE_IMAGE_TYPES as readonly string[]).includes(image.mime)) throw unprocessable('Dieses Bild gehört nicht zum Beitrag.');
    }
    n.content?.forEach(walk);
  };
  if (input.bodyDoc) walk(input.bodyDoc);
  if (ids.length) await tx.update(a).set({ targetId: id, targetKind: kind }).where(and(eq(a.workspaceId, ctx.workspaceId), inArray(a.id, ids)));
  const removed = existing.filter(r => !ids.includes(r.id)).map(r => r.id);
  if (removed.length) await tx.update(a).set({ deletedAt: new Date() }).where(and(eq(a.workspaceId, ctx.workspaceId), inArray(a.id, removed)));
  return { body, bodyDoc: input.bodyDoc ?? null };
}

export async function createAttachment(ctx: ProjectCtx, input: { opId: string; name: string; mime: string; upload: files.Upload }) {
  const name = cleanName(input.name), mime = /^[\w.+-]+\/[\w.+-]+$/.test(input.mime) ? input.mime.toLowerCase() : 'application/octet-stream';
  const id = randomUUID(), storageKey = `${ctx.workspaceId}/${id}`;
  let used = false;
  try {
    const result = await runOperation<TalkAttachmentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'talk.attachment.upload', request: { projectId: ctx.projectId, name, mime, size: input.upload.size, sha256: input.upload.sha256 } }, 201, async tx => {
      if (!used) { await files.commit(input.upload.tmpPath, storageKey); used = true; }
      const [r] = await tx.insert(a).values({ id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, uploaderId: ctx.actor.id, name, mime, storageKey, sha256: input.upload.sha256, size: input.upload.size }).returning();
      // Entwürfe sind privat: erst das Absenden veröffentlicht ein Inhaltsereignis.
      return dto(r!);
    });
    if (result.replayed) await files.discard(input.upload.tmpPath);
    return result;
  } catch (error) { if (used) await files.remove(storageKey); else await files.discard(input.upload.tmpPath); throw error; }
}

export async function attachmentRow(workspaceId: string, projectId: string, id: string) {
  return (await db.select().from(a).where(and(eq(a.workspaceId, workspaceId), eq(a.projectId, projectId), eq(a.id, id), isNull(a.deletedAt))))[0];
}

/** Private, nie abgesendete Entwürfe nach 30 Tagen; entfernte Anhänge nach der Aufbewahrungsfrist. */
export async function purgeTalkAttachments(days: number) {
  const rows = await db.select().from(a).where(sql`(${a.targetId} is null and ${a.createdAt} < now() - interval '30 days') or ${a.deletedAt} < now() - make_interval(days => ${days})`).limit(200);
  for (const r of rows) {
    const removed = await db.delete(a).where(and(eq(a.workspaceId, r.workspaceId), eq(a.id, r.id), sql`(${a.targetId} is null and ${a.createdAt} < now() - interval '30 days') or ${a.deletedAt} < now() - make_interval(days => ${days})`)).returning({ id: a.id });
    if (removed.length) await files.remove(r.storageKey);
  }
}

/** ADR 0220: bereits abgelegte Datei als Entwurfsanhang der Person eintragen (Mail-Antwort); `content()` hängt sie an */
export async function insertStoredDraft(tx: Tx, ctx: ProjectCtx, f: { id: string; name: string; mime: string; size: number; sha256: string; storageKey: string }) {
  await tx.insert(a).values({ id: f.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, uploaderId: ctx.actor.id, name: cleanName(f.name), mime: f.mime, storageKey: f.storageKey, sha256: f.sha256, size: f.size });
  return f.id;
}
