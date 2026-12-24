import { imageResponse } from '../../platform/imagePreview.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { opIdSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';
import { entityCtx } from '../tasks/routes.js';
import * as taskRepo from '../tasks/repository.js';
import * as service from './service.js';
import * as preview from './preview.js';
import { byteRange } from '../docs/assets.js';

export const attachments = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function taskCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('tid') ?? '';
  const projectId = uuid.test(id) ? await taskRepo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  return { ctx: await entityCtx(c, 'task', id), taskId: id };
}

async function attachmentCtx(c: Context<AppEnv>) {
  const id = c.req.param('aid') ?? '';
  return { ctx: await entityCtx(c, 'attachment', id), id };
}

attachments.get('/tasks/:tid/attachments', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json({ items: await service.list(ctx.projectId, taskId) });
});

/**
 * Hochladen als roher Body (kein Multipart): Name im Kopf `x-file-name` (URI-kodiert), opId im Query.
 * Der eigene Kopf `x-werft-upload` erzwingt einen CORS-Preflight – fremde Seiten können so nichts hochladen.
 */
attachments.post('/tasks/:tid/attachments', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  let name = 'Datei';
  try {
    name = decodeURIComponent(c.req.header('x-file-name') ?? 'Datei');
  } catch {
    /* Standardname */
  }
  const upload = await files.receive(c.req.raw.body);
  const r = await service.create(ctx, taskId, { opId: opId.data, name, mime: c.req.header('content-type') ?? '', upload });
  return c.json(r.body, r.status);
});

/** Herunterladen; eingebettet nur für sichere Bildformate, alles andere als Download mit `nosniff` und Sandbox */
attachments.get('/attachments/:aid', async (c) => {
  const { ctx, id } = await attachmentCtx(c);
  const row = await service.getForDownload(ctx.projectId, id);
  if (!row) throw notFound();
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

attachments.get('/attachments/:aid/preview', async (c) => {
  const { ctx, id } = await attachmentCtx(c);
  c.header('cache-control', 'private, no-store');
  return c.json(await preview.previewOf(ctx.projectId, id));
});
attachments.get('/attachments/:aid/preview.pdf', async (c) => {
  const { ctx, id } = await attachmentCtx(c);
  const { pdf, name } = await preview.pdfOf(ctx.projectId, id);
  return new Response(new Uint8Array(pdf), { headers: {
    'content-type': 'application/octet-stream', 'content-length': String(pdf.byteLength),
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'private, no-cache',
  } });
});

const opBody = z.object({ opId: opIdSchema });

attachments.delete('/attachments/:aid', async (c) => {
  const { ctx, id } = await attachmentCtx(c);
  const r = await service.remove(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

attachments.post('/attachments/:aid/restore', async (c) => {
  const { ctx, id } = await attachmentCtx(c);
  const r = await service.remove(ctx, id, (await parseJson(c, opBody)).opId, true);
  return c.json(r.body, r.status);
});
