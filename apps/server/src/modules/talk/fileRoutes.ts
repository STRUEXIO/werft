import { imageResponse } from '../../platform/imagePreview.js';
import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { opIdSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as preview from '../attachments/preview.js';
import { byteRange } from '../docs/assets.js';
import { attachmentRow, createAttachment } from './attachments.js';
export const talkFiles = new Hono<AppEnv>();
async function visibleRow(c: Context<AppEnv>) {
  const actor = requireUser(c), id = c.req.param('aid') ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
  const [location] = await db.select({ projectId: schema.talkAttachment.projectId }).from(schema.talkAttachment).where(eq(schema.talkAttachment.id, id));
  if (!location) throw notFound();
  const ctx = await projectCtx(c, location.projectId);
  const row = await attachmentRow(ctx.workspaceId, ctx.projectId, id);
  if (!row) throw notFound();
  if (row.targetId && row.targetKind) {
    await entityCtx(c, row.targetKind, row.targetId);
    const table = row.targetKind === 'journal' ? schema.journalEntry : row.targetKind === 'topic' ? schema.talkTopic : row.targetKind === 'post' ? schema.talkPost : schema.talkMessage;
    const [parent] = await db.select().from(table).where(and(eq(table.workspaceId, ctx.workspaceId), eq(table.projectId, ctx.projectId), eq(table.id, row.targetId)));
    if (!parent || ('deletedAt' in parent && parent.deletedAt)) throw notFound();
    if (row.targetKind === 'post' && 'topicId' in parent) {
      const [topic] = await db.select().from(schema.talkTopic).where(and(eq(schema.talkTopic.workspaceId, ctx.workspaceId), eq(schema.talkTopic.projectId, ctx.projectId), eq(schema.talkTopic.id, String(parent.topicId))));
      if (!topic || topic.deletedAt) throw notFound();
    }
  }
  else if (row.uploaderId !== actor.id) throw notFound();
  return row;
}
talkFiles.post('/projects/:pid/talk-attachments', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const op = opIdSchema.safeParse(c.req.query('opId')); if (!op.success) throw badRequest('opId fehlt.');
  let name = 'Datei'; try { name = decodeURIComponent(c.req.header('x-file-name') ?? name); } catch { /* Standardname */ }
  const upload = await files.receive(c.req.raw.body);
  const r = await createAttachment(ctx, { opId: op.data, name, mime: c.req.header('content-type') ?? '', upload });
  return c.json(r.body, r.status);
});
talkFiles.get('/talk-attachments/:aid', async (c) => {
  const row = await visibleRow(c);
  const reduced = await imageResponse(c.req.raw, row, c.req.query('size'));
  if (reduced) return reduced;
  const inline = c.req.query('inline') === '1' && (INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime);
  const size = await files.fileSize(row.storageKey).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  const part = byteRange(c.req.header('range'), size);
  if (part === null) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}`, 'cache-control': 'private, no-cache' } });
  const { stream } = await files.open(row.storageKey, part);
  return new Response(stream, {
    status: part ? 206 : 200,
    headers: {
      'content-type': inline ? row.mime : 'application/octet-stream',
      'content-length': String(part ? part.end - part.start + 1 : size),
      'accept-ranges': 'bytes',
      ...(part ? { 'content-range': `bytes ${part.start}-${part.end}/${size}` } : {}),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, no-cache',
    },
  });
});

talkFiles.get('/talk-attachments/:aid/preview', async (c) => {
  const row = await visibleRow(c);
  c.header('cache-control', 'private, no-store');
  return c.json(await preview.previewForRow(row));
});
talkFiles.get('/talk-attachments/:aid/preview.pdf', async (c) => {
  const row = await visibleRow(c);
  const { pdf, name } = await preview.pdfForRow(row);
  return new Response(new Uint8Array(pdf), { headers: {
    'content-type': 'application/octet-stream', 'content-length': String(pdf.byteLength),
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'private, no-cache',
  } });
});
