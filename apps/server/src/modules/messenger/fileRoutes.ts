import { imageResponse } from '../../platform/imagePreview.js';
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { opIdSchema } from '@werft/contracts';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound } from '../../app/errors.js';
import { db, schema as s } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import * as files from '../../platform/files.js';
import { cleanName } from '../attachments/service.js';
import * as preview from '../attachments/preview.js';
import { byteRange } from '../docs/assets.js';
import { conversationAccess, uuid } from './policy.js';

export const messengerFiles = new Hono<AppEnv>();
messengerFiles.post('/:id/files', async c => {
  const actor = requireUser(c), { c: conversation } = await conversationAccess(actor, c.req.param('id'), db, true);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const op = opIdSchema.safeParse(c.req.query('opId')); if (!op.success) throw badRequest('opId fehlt.');
  let filename = 'Datei'; try { filename = decodeURIComponent(c.req.header('x-file-name') ?? filename); } catch { /* Standard */ }
  const name = cleanName(filename), rawMime = c.req.header('content-type') ?? '', mime = /^[\w.+-]+\/[\w.+-]+$/.test(rawMime) ? rawMime.toLowerCase() : 'application/octet-stream';
  const upload = await files.receive(c.req.raw.body), id = randomUUID(), storageKey = `${conversation.workspaceId}/${id}`;
  let used = false;
  try {
    const r = await runOperation({ scope: conversation.workspaceId, actorId: actor.id, opId: op.data, kind: 'messenger.upload', request: { cid: conversation.id, name, mime, size: upload.size, sha256: upload.sha256 } }, 201, async tx => {
      await conversationAccess(actor, conversation.id, tx, true);
      if (!used) { await files.commit(upload.tmpPath, storageKey); used = true; }
      const [row] = await tx.insert(s.messengerAttachment).values({ id, workspaceId: conversation.workspaceId, conversationId: conversation.id, uploaderId: actor.id, name, mime, size: upload.size, sha256: upload.sha256, storageKey }).returning();
      return { id, name, mime, size: upload.size, createdAt: row!.createdAt.toISOString() };
    });
    if (r.replayed) await files.discard(upload.tmpPath); return c.json(r.body, r.status);
  } catch (error) { if (used) await files.remove(storageKey); else await files.discard(upload.tmpPath); throw error; }
});
async function visible(c: Context<AppEnv>) {
  const actor = requireUser(c), id = c.req.param('aid') ?? ''; if (!uuid(id)) throw notFound();
  const [location] = await db.select({ cid: s.messengerAttachment.conversationId }).from(s.messengerAttachment).where(eq(s.messengerAttachment.id, id)); if (!location) throw notFound();
  const { c: conversation } = await conversationAccess(actor, location.cid);
  const [row] = await db.select().from(s.messengerAttachment).where(and(eq(s.messengerAttachment.workspaceId, conversation.workspaceId), eq(s.messengerAttachment.conversationId, conversation.id), eq(s.messengerAttachment.id, id)));
  if (!row || !row.messageId && row.uploaderId !== actor.id) throw notFound();
  if (row.messageId) { const [m] = await db.select({ id: s.messengerMessage.id }).from(s.messengerMessage).where(and(eq(s.messengerMessage.workspaceId, conversation.workspaceId), eq(s.messengerMessage.conversationId, conversation.id), eq(s.messengerMessage.id, row.messageId), isNull(s.messengerMessage.deletedAt))); if (!m) throw notFound(); }
  return row;
}
messengerFiles.get('/files/:aid', async c => {
  const row = await visible(c), inline = c.req.query('inline') === '1' && (INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime);
  const reduced = await imageResponse(c.req.raw, row, c.req.query('size'), 'private, no-store');
  if (reduced) return reduced;
  const size = await files.fileSize(row.storageKey).catch(() => { throw notFound(); }), part = byteRange(c.req.header('range'), size);
  if (part === null) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}`, 'cache-control': 'private, no-store' } });
  const { stream } = await files.open(row.storageKey, part);
  return new Response(stream, { status: part ? 206 : 200, headers: { 'content-type': inline ? row.mime : 'application/octet-stream', 'content-length': String(part ? part.end - part.start + 1 : size), 'accept-ranges': 'bytes', ...(part ? { 'content-range': `bytes ${part.start}-${part.end}/${size}` } : {}), 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`, 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, no-store' } });
});
messengerFiles.get('/files/:aid/preview', async c => { const row = await visible(c); c.header('cache-control', 'private, no-store'); return c.json(await preview.previewForRow(row)); });
messengerFiles.get('/files/:aid/preview.pdf', async c => {
  const { pdf, name } = await preview.pdfForRow(await visible(c));
  return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, no-store' } });
});
export async function purgeMessengerFiles() {
  const a = s.messengerAttachment, expired = sql`(${a.messageId} is null and ${a.createdAt} < now() - interval '30 days') or exists(select 1 from messenger_message m where m.id = ${a.messageId} and m.deleted_at < now() - interval '30 days')`;
  const rows = await db.select().from(a).where(expired).limit(200);
  for (const r of rows) { const removed = await db.delete(a).where(and(eq(a.workspaceId, r.workspaceId), eq(a.id, r.id), expired)).returning({ id: a.id }); if (removed.length) await files.remove(r.storageKey); }
}
