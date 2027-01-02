import { scanEnabled } from './ocr.js';
import { hit } from '../../platform/ratelimit.js';
import { audit } from '../../platform/audit.js';
import { moveIntoFolder } from './folderMove.js';
import { imageResponse } from '../../platform/imagePreview.js';
import { toolAccess } from '../access/service.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { moveIntoFolderInput, moveContentAreaInput, moveFileAreaInput, assignAreaInput, assignFileCommentTaskInput, createFileCommentInput, createFolderInput, fileCommentTaskInput, updateFileCommentInput, fileLinkInput, opIdSchema, updateFileInput, updateFolderInput, transferFilesInput, fileQueryInput, createFileTagInput, updateFileTagInput, mergeFileTagInput, fileTagsInput, fileViewStateSchema, bulkMoveInput, bulkTrashInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { byteRange } from '../docs/assets.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import { understandFile } from '../ai/files.js';
import { aiFileInput } from '@werft/contracts';
import { requestLanguage } from '../../app/errors.js';
import * as taskRepo from '../tasks/repository.js';
import * as repo from './repository.js';
import * as service from './service.js';
import * as fileTransfer from './transfer.js';
import { queryFiles } from './query.js';
import * as tags from './tags.js';
import * as bulk from './bulk.js';
import * as preview from './preview.js';
import * as comments from './comments.js';
import { detailDefaultInput, createLinkFileInput, createTextFileInput, linkLookupInput, linkTitleInput, updateLinkFileInput, updateTextFileInput } from '@werft/contracts';
import { createLink, updateLink, shortcut } from './link.js';
import * as linkLookup from './linkLookup.js';
import { readText, saveText } from './text.js';
import * as drives from '../drives/service.js';

export const filesRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

/** Determine the project via a file or folder ID – strange and unknown look the same (404) */
async function fileCtx(c: Context<AppEnv>) {
  const id = c.req.param('fid') ?? '';
  return { ctx: await entityCtx(c, 'file', id), id };
}
async function folderCtx(c: Context<AppEnv>) {
  const id = c.req.param('oid') ?? '';
  return { ctx: await entityCtx(c, 'folder', id), id };
}

/** Raw upload as for attachments: `x-werft-upload` enforces a preflight, name in `x-file-name`, opId In the Query */
async function receive(c: Context<AppEnv>) {
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  let name = 'Datei';
  try {
    name = decodeURIComponent(c.req.header('x-file-name') ?? 'Datei');
  } catch {
    /* Default name */
  }
  const upload = await storage.receive(c.req.raw.body);
  return { opId: opId.data, name, mime: c.req.header('content-type') ?? '', upload };
}

filesRoutes.get('/projects/:pid/files', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const folderId = c.req.query('folder') || null;
  if (folderId && !uuid.test(folderId)) throw badRequest('Ungültiger Ordner.');
  const folders = await repo.folders(db, ctx.projectId, ctx.access);
  if (folderId && !folders.some((f) => f.id === folderId)) throw notFound('Diesen Ordner gibt es nicht mehr.');
  return c.json({ folders, files: await repo.filesIn(db, ctx.projectId, folderId, ctx.access, ctx.actor.id), ...(await repo.counts(db, ctx.projectId, ctx.access)) });
});

/** 0.149 (ADR 0151): sort, search, narrow down – folder or entire project, pages after filtering */
filesRoutes.get('/projects/:pid/files/query', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const parsed = fileQueryInput.safeParse(c.req.query());
  if (!parsed.success) throw badRequest('Ungültige Abfrage.');
  const input = parsed.data;
  if (input.scope === 'folder' && input.folder) {
    const visible = await repo.folders(db, ctx.projectId, ctx.access);
    if (!visible.some((f) => f.id === input.folder)) throw notFound('Diesen Ordner gibt es nicht mehr.');
  }
  return c.json(await queryFiles(db, ctx.projectId, input, ctx.access, ctx.actor.id));
});

/* ---------- 0.152 (ADR 0154): Tags and saved file views ---------- */
filesRoutes.get('/projects/:pid/file-tags', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await tags.listTags(db, ctx) });
});
filesRoutes.post('/projects/:pid/file-tags', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await tags.createTag(ctx, await parseJson(c, createFileTagInput));
  return c.json(r.body, r.status);
});
filesRoutes.patch('/projects/:pid/file-tags/:id', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const r = await tags.updateTag(ctx, id, await parseJson(c, updateFileTagInput));
  return c.json(r.body, r.status);
});
filesRoutes.post('/projects/:pid/file-tags/:id/merge', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const r = await tags.mergeTag(ctx, id, await parseJson(c, mergeFileTagInput));
  return c.json(r.body, r.status);
});
filesRoutes.delete('/projects/:pid/file-tags/:id', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const r = await tags.deleteTag(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});
filesRoutes.post('/projects/:pid/files/tags', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await tags.setFileTags(ctx, await parseJson(c, fileTagsInput));
  return c.json(r.body, r.status);
});
const fileViewInput = z.object({ opId: opIdSchema, id: z.string().uuid().optional(), expectedVersion: z.number().int().min(1).optional(), name: z.string().trim().min(1).max(60), state: fileViewStateSchema, shared: z.boolean().default(false) });
filesRoutes.get('/projects/:pid/file-views', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await tags.listViews(db, ctx) });
});
filesRoutes.post('/projects/:pid/file-views', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await tags.saveView(ctx, await parseJson(c, fileViewInput));
  return c.json(r.body, r.status);
});
filesRoutes.delete('/projects/:pid/file-views/:id', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const r = await tags.deleteView(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- 0.153 (ADR 0155): Collective actions ---------- */
filesRoutes.post('/projects/:pid/files/move', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, bulkMoveInput);
  if (input.dryRun) return c.json(await bulk.previewMove(ctx, input));
  const r = await bulk.moveFiles(ctx, input);
  return c.json(r.body, r.status);
});
filesRoutes.post('/projects/:pid/files/trash-many', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await bulk.trashFiles(ctx, await parseJson(c, bulkTrashInput));
  return c.json(r.body, r.status);
});
/** ZIP of selection – rights apply when retrieved; IDs in the query (no content in the address) */
filesRoutes.get('/projects/:pid/files/zip', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const ids = (c.req.query('ids') ?? '').split(',').filter((x) => uuid.test(x));
  if (!ids.length || ids.length > bulk.BULK_MAX) throw badRequest('Ungültige Auswahl.');
  const r = await bulk.zipFiles(ctx, ids);
  await audit(db, { action: 'export.files', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { count: ids.length, skipped: r.skipped } });
  return new Response(new Blob([new Uint8Array(r.zip)]), {
    headers: {
      'content-type': 'application/zip',
      'content-length': String(r.zip.byteLength),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      'x-werft-skipped': String(r.skipped),
      'cache-control': 'no-store',
    },
  });
});

filesRoutes.get('/projects/:pid/files/trash', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await repo.trash(db, ctx.projectId, ctx.access) });
});

filesRoutes.get('/projects/:pid/files/attachments', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await repo.taskAttachments(db, ctx.projectId, ctx.access) });
});

/** W03: Images for the cover image choice (all folders, only visible) */
filesRoutes.get('/projects/:pid/files/images', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  // ADR 0235: without the “files” tool, no images from the shelf
  return c.json({ items: await repo.visibleImages(db, ctx.projectId, toolAccess(ctx.access, 'files')) });
});

/** 0.145 (ADR 0147): Files in another project (preview with `dryRun`) */
filesRoutes.post('/projects/:pid/files/transfer', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const input = await parseJson(c, transferFilesInput);
  if (input.dryRun) return c.json(await fileTransfer.previewFiles(ctx, input));
  const r = await fileTransfer.transferFiles(ctx, input);
  return c.json(r.body, r.status);
});

filesRoutes.post('/projects/:pid/files/text', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await saveText(ctx, await parseJson(c, createTextFileInput));
  return c.json(r.body, r.status);
});

/** 0.299 (ADR 0306): links in the files */
filesRoutes.post('/projects/:pid/files/link', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await createLink(ctx, await parseJson(c, createLinkFileInput));
  return c.json(r.body, r.status);
});

/** ADR 0318: title suggestion and link check – only when the instance allows fetching links */
filesRoutes.post('/projects/:pid/files/link-title', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  await hit(`link-title:${ctx.actor.id}`, 30, 60_000);
  return c.json(await linkLookup.suggestTitle(ctx, (await parseJson(c, linkTitleInput)).url));
});
filesRoutes.post('/files/:fid/link-check', async (c) => {
  const { ctx, id } = await fileCtx(c);
  await hit(`link-check:${ctx.actor.id}`, 20, 60_000);
  return c.json(await linkLookup.checkNow(ctx, id));
});
filesRoutes.get('/admin/link-lookup', async (c) => c.json(await linkLookup.lookupDto(requireUser(c))));
filesRoutes.put('/admin/link-lookup', async (c) => c.json(await linkLookup.setLookup(requireUser(c), await parseJson(c, linkLookupInput))));
filesRoutes.get('/admin/detail-default', async (c) => c.json(await linkLookup.detailDefaultDto(requireUser(c))));
filesRoutes.put('/admin/detail-default', async (c) => c.json(await linkLookup.setDetailDefault(requireUser(c), await parseJson(c, detailDefaultInput))));

filesRoutes.put('/files/:fid/link', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await updateLink(ctx, id, await parseJson(c, updateLinkFileInput));
  return c.json(r.body, r.status);
});

filesRoutes.get('/files/:fid/text', async (c) => {
  const { ctx, id } = await fileCtx(c);
  c.header('Cache-Control', 'private, no-store');
  return c.json(await readText(ctx, id));
});

filesRoutes.put('/files/:fid/text', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const input = await parseJson(c, updateTextFileInput);
  const file = await repo.fileDto(db, ctx.projectId, id, ctx.access, ctx.actor.id);
  if (!file || file.deletedAt) throw notFound();
  const r = await saveText(ctx, { ...input, name: file.name, folderId: null, fileId: id, originalMime: file.mime });
  return c.json(r.body, r.status);
});

filesRoutes.post('/projects/:pid/files', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const folderId = c.req.query('folder') || null;
  if (folderId && !uuid.test(folderId)) throw badRequest('Ungültiger Ordner.');
  const raw = c.req.query('same');
  if (raw && raw !== 'version' && raw !== 'new') throw badRequest('Ungültige Angabe „same“.');
  const same = raw as 'version' | 'new' | undefined;
  const r = await service.upload(ctx, { ...(await receive(c)), folderId, ...(same ? { same } : {}) });
  return c.json(r.body, r.status);
});

filesRoutes.get('/files/:fid/search-status', async c => {
  const { ctx, id } = await fileCtx(c);
  const [row] = await db.execute(sql`select x.format, coalesce(x.status,'pending') as status from file f
    join file_version v on v.id=f.current_version_id and v.file_id=f.id
    left join file_search_text x on x.version_id=v.id and right(lower(f.name),length(x.format)+1)='.' || x.format
    where f.id=${id} and f.project_id=${ctx.projectId} and f.deleted_at is null
      and lower(f.name) ~ '[.](pdf|docx|xlsx|pptx)$' and v.remote is null and v.link_url is null`);
  if (!row) throw notFound();
  c.header('Cache-Control', 'private, no-store');
  return c.json({ status: row.status === 'empty' && scanEnabled() && row.format === 'pdf'
    ? 'ocr_pending' : row.status });
});

filesRoutes.get('/files/:fid', async (c) => {
  const { ctx, id } = await fileCtx(c);
  return c.json(await repo.fileDto(db, ctx.projectId, id, ctx.access, ctx.actor.id));
});

filesRoutes.post('/files/:fid/versions', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.upload(ctx, { ...(await receive(c)), folderId: null, fileId: id });
  return c.json(r.body, r.status);
});

filesRoutes.get('/files/:fid/versions', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const row = await repo.getFile(db, ctx.projectId, id);
  return c.json({ items: await repo.versions(db, ctx.projectId, id, row?.currentVersionId ?? null) });
});

filesRoutes.post('/files/:fid/versions/:vid/restore', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const vid = c.req.param('vid');
  if (!uuid.test(vid)) throw notFound();
  const r = await service.restoreVersion(ctx, id, vid, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

filesRoutes.patch('/files/:fid', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateFileInput));
  return c.json(r.body, r.status);
});

filesRoutes.delete('/files/:fid', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.trash(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

filesRoutes.post('/files/:fid/restore', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.trash(ctx, id, (await parseJson(c, opBody)).opId, true);
  return c.json(r.body, r.status);
});

filesRoutes.put('/files/:fid/links', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.setLink(ctx, id, await parseJson(c, fileLinkInput));
  return c.json(r.body, r.status);
});

// ---------- Project Island W08: File feedback, personal reading status ----------
const commentId = (c: Context<AppEnv>) => {
  const id = c.req.param('cid') ?? '';
  if (!uuid.test(id)) throw notFound('Diese Rückmeldung gibt es nicht mehr.');
  return id;
};

filesRoutes.get('/files/:fid/comments', async (c) => {
  const { ctx, id } = await fileCtx(c);
  return c.json({ items: await comments.list(ctx, id) });
});

filesRoutes.post('/files/:fid/comments', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.create(ctx, id, await parseJson(c, createFileCommentInput));
  return c.json(r.body, r.status);
});

filesRoutes.patch('/files/:fid/comments/:cid', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.update(ctx, id, commentId(c), await parseJson(c, updateFileCommentInput));
  return c.json(r.body, r.status);
});

filesRoutes.delete('/files/:fid/comments/:cid', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.remove(ctx, id, commentId(c), (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

const fileTaskInput = fileCommentTaskInput.pick({ opId: true, title: true, listId: true, safeList: true }).strict();
filesRoutes.post('/files/:fid/task', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.fileToTask(ctx, id, await parseJson(c, fileTaskInput));
  return c.json(r.body, r.status);
});

filesRoutes.post('/files/:fid/comments/:cid/task', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.toTask(ctx, id, commentId(c), await parseJson(c, fileCommentTaskInput));
  return c.json(r.body, r.status);
});

// F02: Assigning or solving feedback to an existing task
filesRoutes.put('/files/:fid/comments/:cid/task', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await comments.assignTask(ctx, id, commentId(c), await parseJson(c, assignFileCommentTaskInput));
  return c.json(r.body, r.status);
});

// F02: Occasions of a task (returns to files)
filesRoutes.get('/tasks/:tid/feedback', async (c) => {
  const ctx = await entityCtx(c, 'task', c.req.param('tid'));
  return c.json({ items: await comments.feedbackOfTask({ ...ctx, access: toolAccess(ctx.access, 'files') }, c.req.param('tid')) });
});

/** ADR 0329: „Dateien verstehen“ – summary, tasks or a question (preview only) */
filesRoutes.post('/files/:fid/ai', async (c) => {
  const { ctx, id } = await fileCtx(c);
  return c.json(await understandFile({ ...ctx, access: toolAccess(ctx.access, 'files') }, id, await parseJson(c, aiFileInput), requestLanguage(c)));
});

filesRoutes.put('/files/:fid/seen', async (c) => {
  const { ctx, id } = await fileCtx(c);
  await comments.markSeen(ctx, id);
  return c.body(null, 204);
});

/**
 * Downloading (also older versions of) `?version=`Embedded only secure raster images; anything but download
 * with `nosniff` and sandbox – the browser displays PDFs from the bytes via pdf.js, never as its own document.
 */
filesRoutes.get('/files/:fid/download', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const version = c.req.query('version');
  if (version && !uuid.test(version)) throw badRequest('Ungültige Fassung.');
  const row = await service.forDownload(ctx.projectId, id, version);
  if (!row) throw notFound();
  // ADR 0363: the current version of a linked external file comes from its service (in the browser; API tokens get the shortcut)
  if (row.remote && !version && !c.get('token') && c.req.query('shortcut') !== '1') return drives.remoteContent(ctx, id, c.req.header('range'), c.req.query('inline') === '1');
  const label = row.remote && (await repo.protectedShortcuts(db, [row.remote]))(row.remote);
  if (label) {
    const local = repo.internalShortcut(ctx.projectId, id, label);
    return new Response(shortcut(local.url), { headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(local.name)}.url`,
      'cache-control': 'private, no-store',
    } });
  }
  const reduced = await imageResponse(c.req.raw, row, c.req.query('size'));
  if (reduced) return reduced;
  const inline = c.req.query('inline') === '1' && (INLINE_IMAGE_TYPES as readonly string[]).includes(row.mime);
  // ADR 0341: byte ranges, so players can seek in video and audio (one range; otherwise the whole file)
  const total = await storage.fileSize(row.storageKey).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  const range = byteRange(c.req.header('range'), total);
  if (range === null) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' } });
  const { stream } = await storage.open(row.storageKey, range).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  return new Response(stream, {
    status: range ? 206 : 200,
    headers: {
      'content-type': inline ? row.mime : 'application/octet-stream',
      'content-length': String(range ? range.end - range.start + 1 : total),
      'accept-ranges': 'bytes',
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${total}` } : {}),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      // A certain version never changes; the current one (without `?version=`) can change at any time (Audit F01).
      'cache-control': version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    },
  });
});

/** ADR 0130: Office preview (PDF per version) – same rights as downloading, never output as a separate document */
filesRoutes.get('/files/:fid/preview', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const version = c.req.query('version');
  if (version && !uuid.test(version)) throw badRequest('Ungültige Fassung.');
  return c.json(await preview.previewOf(ctx.projectId, id, version));
});
filesRoutes.post('/files/:fid/preview/retry', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const version = c.req.query('version');
  if (version && !uuid.test(version)) throw badRequest('Ungültige Fassung.');
  return c.json(await preview.retry(ctx.projectId, id, version));
});
filesRoutes.get('/files/:fid/preview.pdf', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const version = c.req.query('version');
  if (version && !uuid.test(version)) throw badRequest('Ungültige Fassung.');
  const row = await preview.pdfOf(ctx.projectId, id, version);
  const { stream, size } = await storage.open(row.storageKey).catch(() => {
    throw notFound('Die Vorschau fehlt im Speicher.');
  });
  return new Response(stream, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    },
  });
});

filesRoutes.post('/projects/:pid/folders', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createFolder(ctx, await parseJson(c, createFolderInput));
  return c.json(r.body, r.status);
});

filesRoutes.post('/folders/:oid/folder-move',async c=>{const {ctx,id}=await folderCtx(c);const r=await moveIntoFolder(ctx,'folder',id,await parseJson(c,moveIntoFolderInput));return c.json(r.body,r.status);});
filesRoutes.post('/files/:fid/folder-move',async c=>{const {ctx,id}=await fileCtx(c);const r=await moveIntoFolder(ctx,'file',id,await parseJson(c,moveIntoFolderInput));return c.json(r.body,r.status);});
filesRoutes.post('/folders/:oid/area-move', async (c) => {
  const { ctx, id } = await folderCtx(c);
  const r = await service.assignFolderArea(ctx, id, { ...await parseJson(c, moveContentAreaInput), moveRoot: true });
  return c.json(r.body, r.status);
});
filesRoutes.post('/files/:fid/area-move', async (c) => {
  const { ctx, id } = await fileCtx(c);
  const r = await service.moveFileArea(ctx, id, await parseJson(c, moveFileAreaInput));
  return c.json(r.body, r.status);
});

filesRoutes.put('/folders/:oid/area', async (c) => {
  const { ctx, id } = await folderCtx(c);
  const r = await service.assignFolderArea(ctx, id, await parseJson(c, assignAreaInput));
  return c.json(r.body, r.status);
});

filesRoutes.patch('/folders/:oid', async (c) => {
  const { ctx, id } = await folderCtx(c);
  const r = await service.updateFolder(ctx, id, await parseJson(c, updateFolderInput));
  return c.json(r.body, r.status);
});

filesRoutes.delete('/folders/:oid', async (c) => {
  const { ctx, id } = await folderCtx(c);
  const r = await service.dissolveFolder(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/** Files from the shelf that are associated with a task (in the task details) */
filesRoutes.get('/tasks/:tid/files', async (c) => {
  requireUser(c);
  const tid = c.req.param('tid');
  const projectId = uuid.test(tid) ? await taskRepo.projectIdOfTask(db, tid) : null;
  if (!projectId) throw notFound();
  const ctx = await entityCtx(c, 'task', tid);
  return c.json({ items: await repo.filesOfTask(db, ctx.projectId, tid, toolAccess(ctx.access, 'files')) });
});
