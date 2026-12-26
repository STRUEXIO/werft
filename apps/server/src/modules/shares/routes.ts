import { Hono, type Context } from 'hono';
import { assetResponse, byteRange } from '../docs/assets.js';
import * as attachmentPreview from '../attachments/preview.js';
import * as filePreview from '../files/preview.js';
import { setCookie } from 'hono/cookie';
import { config } from '../../app/config.js';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { createShareInput, journalSharePreviewInput, opIdSchema, taskSharePreviewInput, unlockShareInput, updateShareInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import * as material from './material.js';
import { imageResponse } from '../../platform/imagePreview.js';
import { INLINE_IMAGE_TYPES, SHARE_KINDS, type ShareKind } from '@werft/domain';

/** Manage sharing links (P20, ADR 0023) – members; guests do not see or generate links */
export const shareRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function memberCtx(c: Context<AppEnv>, projectId: string) {
  const ctx = await projectCtx(c, projectId);
  if (ctx.role === 'guest') throw notFound();
  return ctx;
}

async function linkCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.shareLink.projectId }).from(schema.shareLink).where(eq(schema.shareLink.id, id));
  if (!row) throw notFound();
  return { ctx: await memberCtx(c, row.projectId), id };
}

shareRoutes.get('/projects/:pid/shares', async (c) => {
  const ctx = await memberCtx(c, c.req.param('pid'));
  const target = c.req.query('target');
  const kind = c.req.query('kind') as ShareKind | undefined;
  if (target && !uuid.test(target)) throw notFound();
  if (kind && !(SHARE_KINDS as readonly string[]).includes(kind)) throw notFound();
  return c.json({ items: await service.list(ctx, target, kind) });
});

/** Briefing AF26: Recipient Preview – who sees this content with what level (read only, does not grant rights) */
shareRoutes.get('/projects/:pid/audience', async (c) => {
  const ctx = await memberCtx(c, c.req.param('pid'));
  const kind = c.req.query('kind') as ShareKind;
  const id = c.req.query('id') ?? '';
  if (!(SHARE_KINDS as readonly string[]).includes(kind) || !uuid.test(id)) throw notFound();
  return c.json(await service.audience(ctx, kind, id));
});

shareRoutes.post('/projects/:pid/shares', async (c) => {
  const ctx = await memberCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createShareInput));
  return c.json(r.body, r.status);
});

shareRoutes.post('/projects/:pid/shares/task-preview', async (c) => {
  const ctx = await memberCtx(c, c.req.param('pid'));
  const input = await parseJson(c, taskSharePreviewInput);
  c.header('cache-control', 'private, no-store');
  return c.json(await service.previewTask(ctx, input.targetId, input.taskScope));
});

/** ADR 0214: This is what the journal link looks like – first page with the filters of the preview, without link and retrieval */
shareRoutes.post('/projects/:pid/shares/journal-preview', async (c) => {
  const ctx = await memberCtx(c, c.req.param('pid'));
  const input = await parseJson(c, journalSharePreviewInput);
  c.header('cache-control', 'private, no-store');
  return c.json(await service.previewJournal(ctx, input.targetId, input.journalScope, c.req.query()));
});

shareRoutes.get('/shares/:id', async (c) => {
  const { ctx, id } = await linkCtx(c);
  return c.json(await service.get(ctx, id));
});

shareRoutes.patch('/shares/:id', async (c) => {
  const { ctx, id } = await linkCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateShareInput));
  return c.json(r.body, r.status);
});

shareRoutes.delete('/shares/:id', async (c) => {
  const { ctx, id } = await linkCtx(c);
  const r = await service.revoke(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- Public: the link is the access ---------- */

export const sharePublic = new Hono<AppEnv>();
const passOf = (c: Context<AppEnv>) => c.req.header('x-share-pass') ?? c.req.query('p') ?? undefined;
const quiet = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-store' };

const materialFolder = (c: Context<AppEnv>) => {
  const id = c.req.query('folder');
  if (id && !uuid.test(id)) throw notFound();
  return id;
};
sharePublic.get('/s/:token/material', async c => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const parsed = z.coerce.number().int().min(0).max(1_000_000).safeParse(c.req.query('offset') ?? 0);
  if (!parsed.success) throw badRequest('Ungültige Seite.');
  return c.json(await material.materialPage(c.req.param('token'), passOf(c), materialFolder(c), parsed.data), 200, quiet);
});
sharePublic.get('/s/:token/material/files/:fid', async c => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const id = c.req.param('fid'); if (!uuid.test(id)) throw notFound();
  const inline = c.req.query('inline') === '1';
  const row = await material.materialFile(c.req.param('token'), passOf(c), id, !inline);
  if (inline && c.req.query('size')) { const reduced = await imageResponse(c.req.raw, row, c.req.query('size')); if (reduced) { for (const [k,v] of Object.entries(quiet)) reduced.headers.set(k,v); return reduced; } }
  return sharedBytes(c, row, inline);
});
sharePublic.get('/s/:token/material/files/:fid/preview', async c => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const id = c.req.param('fid'); if (!uuid.test(id)) throw notFound();
  const f = await material.materialFile(c.req.param('token'), passOf(c), id);
  const result = await filePreview.previewOf(f.projectId, id, f.versionId);
  return c.json({ state: result.state, reason: result.reason, pages: result.pages, sheets: result.sheets }, 200, quiet);
});
sharePublic.get('/s/:token/material/files/:fid/preview.pdf', async c => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const id = c.req.param('fid'); if (!uuid.test(id)) throw notFound();
  const f = await material.materialFile(c.req.param('token'), passOf(c), id);
  return sharedBytes(c, { ...await filePreview.pdfOf(f.projectId, id, f.versionId), mime: 'application/pdf' });
});
sharePublic.get('/s/:token/material.zip', async c => {
  await hit(`share-zip:${clientIp(c)}`, 10, 60_000);
  const r = await material.materialZip(c.req.param('token'), passOf(c));
  return new Response(new Uint8Array(r.zip), { headers: { ...quiet, 'content-type': 'application/zip', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}` } });
});
sharePublic.post('/s/:token/material/uploads', async c => {
  await hit(`share-upload:${clientIp(c)}`, 30, 60_000);
  const folder = materialFolder(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const parsed = opIdSchema.safeParse(c.req.query('opId')); if (!parsed.success) throw badRequest('opId fehlt.');
  await material.uploadGrant(c.req.param('token'), passOf(c), folder);
  let name = 'Datei'; try { name = decodeURIComponent(c.req.header('x-file-name') ?? name); } catch { throw badRequest('Ungültiger Dateiname.'); }
  const upload = await storage.receive(c.req.raw.body);
  return c.json(await material.materialUpload(c.req.param('token'), passOf(c), folder, { opId: parsed.data, name, mime: c.req.header('content-type') ?? '', upload }), 201, quiet);
});

async function sharedTaskFile(c: Context<AppEnv>, download = false) {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const kind = c.req.param('kind'), id = c.req.param('fid') ?? '';
  if ((kind !== 'attachment' && kind !== 'file') || !uuid.test(id)) throw notFound();
  return service.taskFile(c.req.param('token')!, passOf(c), kind, id, download);
}

async function sharedBytes(c: Context<AppEnv>, row: { storageKey: string; name: string; mime: string }, inline = false) {
  const size = await storage.fileSize(row.storageKey).catch(() => { throw notFound(); });
  const part = byteRange(c.req.header('range'), size);
  if (part === null) return new Response(null, { status: 416, headers: { ...quiet, 'content-range': `bytes */${size}` } });
  const { stream } = await storage.open(row.storageKey, part);
  const show = inline && ((INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime) || /^(video|audio)\//.test(row.mime));
  return new Response(stream, { status: part ? 206 : 200, headers: {
    ...quiet, 'content-type': show ? row.mime : 'application/octet-stream',
    'content-length': String(part ? part.end - part.start + 1 : size), 'accept-ranges': 'bytes',
    ...(part ? { 'content-range': `bytes ${part.start}-${part.end}/${size}` } : {}),
    'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'",
  } });
}

sharePublic.get('/s/:token/task-files/:kind/:fid', async c => {
  const inline = c.req.query('inline') === '1';
  return sharedBytes(c, await sharedTaskFile(c, !inline), inline);
});
sharePublic.get('/s/:token/task-files/:kind/:fid/preview', async c => {
  const f = await sharedTaskFile(c);
  const result = f.kind === 'attachment' ? await attachmentPreview.previewOf(f.projectId, f.id) : await filePreview.previewOf(f.projectId, f.id);
  return c.json({ state: result.state, reason: result.reason, pages: result.pages, sheets: result.sheets }, 200, quiet);
});
sharePublic.get('/s/:token/task-files/:kind/:fid/preview.pdf', async c => {
  const f = await sharedTaskFile(c);
  if (f.kind === 'file') return sharedBytes(c, { ...await filePreview.pdfOf(f.projectId, f.id), mime: 'application/pdf' });
  const { pdf, name } = await attachmentPreview.pdfOf(f.projectId, f.id);
  return new Response(new Uint8Array(pdf), { headers: { ...quiet, 'content-type': 'application/octet-stream', 'content-length': String(pdf.byteLength), 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" } });
});

/* ADR 0214: Project Journal – Entries Page by Page, Search and Filter within the Scope */
/** ADR 0342: shared run sheet – live data (polled by the page) and PDF (`?who=` highlights one trade) */
sharePublic.get('/s/:token/runsheet', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const data = await service.runSheetData(c.req.param('token'), passOf(c));
  if (!data) throw notFound('Dieser Link gilt nicht (mehr).');
  return c.json(data, 200, quiet);
});
sharePublic.get('/s/:token/runsheet.xlsx', async (c) => {
  await hit(`share:${clientIp(c)}`, 60, 60_000);
  const f = await service.runSheetXlsx(c.req.param('token'), passOf(c));
  if (!f) throw notFound('Dieser Link gilt nicht (mehr).');
  return new Response(new Uint8Array(f.data), { headers: { ...quiet, 'content-type': f.type, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff' } });
});
sharePublic.get('/s/:token/runsheet.pdf', async (c) => {
  await hit(`share:${clientIp(c)}`, 60, 60_000);
  const r = await service.runSheetPdf(c.req.param('token'), passOf(c), c.req.query('who')?.slice(0, 120) || null);
  if (!r) throw notFound('Dieser Link gilt nicht (mehr).');
  return new Response(new Uint8Array(r.data), { headers: { ...quiet, 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`, 'x-content-type-options': 'nosniff' } });
});
/** ADR 0357: shared plan – background picture and PDF */
sharePublic.get('/s/:token/plan/background', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const data = await service.planBackground(c.req.param('token'), passOf(c));
  if (!data) throw notFound('Dieser Link gilt nicht (mehr).');
  return new Response(new Uint8Array(data), { headers: { ...quiet, 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
});
sharePublic.get('/s/:token/plan.pdf', async (c) => {
  await hit(`share:${clientIp(c)}`, 60, 60_000);
  const r = await service.planPdf(c.req.param('token'), passOf(c));
  if (!r) throw notFound('Dieser Link gilt nicht (mehr).');
  return new Response(new Uint8Array(r.data), { headers: { ...quiet, 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`, 'x-content-type-options': 'nosniff' } });
});
sharePublic.get('/s/:token/journal', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const { q, kind, from, until, area, after, origin } = c.req.query();
  const page = await service.journalPage(c.req.param('token'), passOf(c), { q, kind, from, until, area, after, origin });
  if (!page) throw notFound('Dieser Link gilt nicht (mehr).');
  return c.json(page, 200, quiet);
});
sharePublic.get('/s/:token/journal-files/:fid', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const id = c.req.param('fid');
  if (!uuid.test(id)) throw notFound();
  const inline = c.req.query('inline') === '1';
  return sharedBytes(c, await service.journalFile(c.req.param('token'), passOf(c), id, !inline), inline);
});

sharePublic.get('/s/:token', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const dto = await service.view(c.req.param('token'), passOf(c));
  if (!dto) throw notFound('Dieser Link gilt nicht (mehr).');
  // P22: Co-writing – Images of the page are loaded by the editor via /api/doc-assets (cookie for this only, 12 hours)
  if (dto.page?.edit) {
    setCookie(c, service.SHARE_COOKIE, service.cookieOf(c.req.param('token'), passOf(c)), {
      path: '/api/doc-assets',
      httpOnly: true,
      sameSite: 'Strict',
      secure: new URL(config.publicUrl).protocol === 'https:',
      maxAge: 12 * 3600,
    });
  }
  return c.json(dto, 200, quiet);
});

sharePublic.post('/s/:token/unlock', async (c) => {
  // Brake password rates: per address and link
  await hit(`share-pw:${clientIp(c)}:${c.req.param('token').slice(0, 12)}`, 10, 15 * 60_000);
  const { password } = await parseJson(c, unlockShareInput);
  const r = await service.unlock(c.req.param('token'), password);
  if (!r) throw notFound('Dieser Link gilt nicht (mehr).');
  return c.json(r, 200, quiet);
});

sharePublic.get('/s/:token/download', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const inline = c.req.query('inline') === '1';
  const row = await service.download(c.req.param('token'), passOf(c), inline);
  if (!row) throw notFound('Dieser Link gilt nicht (mehr).');
  const { stream, size } = await storage.open(row.storageKey).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  const show = inline && row.mime.startsWith('image/');
  return new Response(stream, {
    headers: {
      ...quiet,
      'content-type': show ? row.mime : 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
    },
  });
});

sharePublic.get('/s/:token/assets/:aid', async (c) => {
  await hit(`share:${clientIp(c)}`, 300, 60_000);
  const aid = c.req.param('aid');
  if (!uuid.test(aid)) throw notFound();
  const a = await service.asset(c.req.param('token'), passOf(c), aid);
  if (!a) throw notFound();
  return assetResponse(a, c.req.header('range'), 'no-store');
});
