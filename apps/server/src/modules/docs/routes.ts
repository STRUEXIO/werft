import { docBrand } from './brand.js';
import { imageResponse } from '../../platform/imagePreview.js';
import { getCookie } from 'hono/cookie';
import { assetResponse, VIDEO_TYPES } from './assets.js';
import { assetViaCookie, SHARE_COOKIE } from '../shares/service.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { transferPagesInput, moveContentAreaInput, assignAreaInput, docsHomeInput, pageReviewInput, pageTaskInput, createPageCommentInput, createPageInput, movePageInput, opIdSchema, saveVersionInput, updatePageCommentInput, updatePageInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { AppError, badRequest, notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as repo from './repository.js';
import { freezeEmbeds, jsonToDocx, jsonToHtml, jsonToMarkdown, resolvePageLinks, stateToJson } from './richtext.js';
import * as embeds from '../embeds/service.js';
import { todayIn } from '@werft/domain';
import { config } from '../../app/config.js';
import { flushPage, resetRoom } from './rooms.js';
import * as pageTransfer from './transfer.js';
import * as service from './service.js';
import * as pkg from './package.js';
import { createHash } from 'node:crypto';
import { withNoteMetadata } from './noteMetadata.js';

export const docsRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function ctxOf(c: Context<AppEnv>, projectId: string) {
  return projectCtx(c, projectId);
}

/** Über eine Seiten-ID das Projekt ermitteln – fremd, unbekannt und verborgen sehen gleich aus (404) */
async function pageCtx(c: Context<AppEnv>) {
  const id = c.req.param('id') ?? '';
  return { ctx: await entityCtx(c, 'page', id), id };
}

async function commentCtx(c: Context<AppEnv>) {
  const id = c.req.param('cid') ?? '';
  return { ctx: await entityCtx(c, 'pageComment', id), id };
}

/* ---------- Seiten ---------- */

docsRoutes.get('/projects/:pid/pages', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const items = await repo.pages(db, ctx.projectId, ctx.access);
  // ADR 0136: Startseite nur, wenn die Person sie sieht
  return c.json({ items, home: await service.docsHome(ctx.projectId, new Set(items.map((p) => p.id))) });
});

/** ADR 0250: Vorschauzeilen für die Kartenansicht der Notizen – nur sichtbare Seiten, nur der Anfang des Texts */
docsRoutes.get('/projects/:pid/pages/excerpts', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const ids = (await repo.pages(db, ctx.projectId, ctx.access)).map((p) => p.id);
  if (!ids.length) return c.json({ items: [] });
  const rows = await db
    .select({ pageId: schema.docContent.pageId, excerpt: sql<string>`left(regexp_replace(${schema.docContent.text}, ${String.raw`\s+`}, ' ', 'g'), 240)` })
    .from(schema.docContent)
    .where(and(eq(schema.docContent.projectId, ctx.projectId), inArray(schema.docContent.pageId, ids)));
  c.header('cache-control', 'private, no-cache');
  return c.json({ items: rows.map((r) => ({ pageId: r.pageId, excerpt: r.excerpt.trim() })).filter((r) => r.excerpt) });
});

docsRoutes.put('/projects/:pid/docs-home', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const r = await service.setDocsHome(ctx, await parseJson(c, docsHomeInput));
  return c.json(r.body, r.status);
});

docsRoutes.get('/pages/:id/backlinks', async (c) => {
  const { ctx, id } = await pageCtx(c);
  return c.json({ items: await service.backlinks(ctx, id) });
});

docsRoutes.patch('/pages/:id/review', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.setReview(ctx as typeof ctx & { role: string }, id, await parseJson(c, pageReviewInput));
  return c.json(r.body, r.status);
});

docsRoutes.get('/projects/:pid/pages/trash', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  return c.json({ items: await repo.trashed(db, ctx.projectId, ctx.access) });
});

docsRoutes.post('/projects/:pid/pages', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const r = await service.createPage(ctx, await parseJson(c, createPageInput));
  return c.json(r.body, r.status);
});

docsRoutes.get('/pages/:id', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const page = await repo.pageDetail(db, ctx.projectId, id);
  if (!page) throw notFound();
  return c.json(page);
});

docsRoutes.patch('/pages/:id', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.renamePage(ctx, id, await parseJson(c, updatePageInput));
  return c.json(r.body, r.status);
});

docsRoutes.post('/pages/:id/area-move', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.assignPageArea(ctx, id, { ...await parseJson(c, moveContentAreaInput), moveRoot: true });
  return c.json(r.body, r.status);
});

docsRoutes.put('/pages/:id/area', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.assignPageArea(ctx, id, await parseJson(c, assignAreaInput));
  return c.json(r.body, r.status);
});

docsRoutes.post('/pages/:id/move', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.movePage(ctx, id, await parseJson(c, movePageInput));
  return c.json(r.body, r.status);
});

/** ADR 0141: Seite mit Unterseiten in ein anderes Projekt (Vorschau mit `dryRun`) */
docsRoutes.post('/pages/:id/transfer', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const input = await parseJson(c, transferPagesInput);
  if (input.dryRun) return c.json(await pageTransfer.previewPages(ctx, id, input));
  // offene Räume vorher speichern, danach alle hinaus (sie verbinden sich neu und werden im Ziel neu geprüft)
  for (const pid of await repo.subtree(db, ctx.projectId, id)) await flushPage(pid);
  const r = await pageTransfer.transferPages(ctx, id, input);
  if (r.status === 200) for (const pid of (r.body as { ids: string[] }).ids) resetRoom(pid);
  return c.json(r.body, r.status);
});

docsRoutes.delete('/pages/:id', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.archivePage(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

docsRoutes.post('/pages/:id/restore', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.archivePage(ctx, id, (await parseJson(c, opBody)).opId, true);
  return c.json(r.body, r.status);
});

/* ---------- Versionen ---------- */

docsRoutes.get('/pages/:id/versions', async (c) => {
  const { id } = await pageCtx(c);
  return c.json({ items: await repo.versions(db, id) });
});

docsRoutes.post('/pages/:id/versions', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const input = await parseJson(c, saveVersionInput);
  await flushPage(id);
  const r = await service.saveVersion(ctx, id, input);
  return c.json(r.body, r.status);
});

docsRoutes.get('/pages/:id/versions/:vid', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const vid = c.req.param('vid');
  if (!uuid.test(vid)) throw notFound();
  await flushPage(id);
  const v = await service.versionDetail(ctx.projectId, id, vid);
  if (!v) throw notFound('Diese Version gibt es nicht.');
  return c.json(v);
});

docsRoutes.post('/pages/:id/versions/:vid/restore', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const vid = c.req.param('vid');
  if (!uuid.test(vid)) throw notFound();
  const { opId } = await parseJson(c, opBody);
  await flushPage(id);
  const r = await service.restoreVersion(ctx, id, vid, opId);
  return c.json(r.body, r.status);
});

/* ---------- Kommentare ---------- */

docsRoutes.get('/pages/:id/comments', async (c) => {
  const { id } = await pageCtx(c);
  return c.json({ items: await repo.comments(db, id) });
});

docsRoutes.post('/pages/:id/comments', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.createComment(ctx, id, await parseJson(c, createPageCommentInput));
  return c.json(r.body, r.status);
});

docsRoutes.patch('/page-comments/:cid', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.updateComment(ctx, id, await parseJson(c, updatePageCommentInput));
  return c.json(r.body, r.status);
});

docsRoutes.delete('/page-comments/:cid', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.removeComment(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- Bilder ---------- */

docsRoutes.post('/pages/:id/assets', async (c) => {
  const { ctx, id } = await pageCtx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const mime = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  const limit = VIDEO_TYPES.includes(mime) ? storage.maxUploadBytes() : Math.min(10 * 1024 * 1024, storage.maxUploadBytes());
  const upload = await storage.receive(c.req.raw.body, limit);
  const r = await service.addAsset(ctx, id, { opId: opId.data, mime, upload });
  return c.json(r.body, r.status);
});

/** Bilder in Seiten: nur Rasterbilder, eingebettet, mit Sandbox und nosniff */
docsRoutes.get('/doc-assets/:aid', async (c) => {
  const id = c.req.param('aid');
  // P22: ohne Konto, aber mit Mitschreib-Link dieser Seite (Cookie nur für diesen Pfad)
  const viaLink = !c.get('user') && getCookie(c, SHARE_COOKIE);
  const a = viaLink ? await assetViaCookie(viaLink, id).catch(() => null) : await service.asset((await entityCtx(c, 'docAsset', id)).projectId, id);
  if (!a) throw notFound();
  const reduced = await imageResponse(c.req.raw, a, c.req.query('size'));
  if (reduced) return reduced;
  return assetResponse(a, c.req.header('range'));
});

/* ---------- Export ---------- */

async function readAll(stream: ReadableStream): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array);
  }
  return Buffer.concat(chunks);
}

const fileName = (title: string, ext: string) => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 100) || 'Seite'}.${ext}`;

docsRoutes.get('/pages/:id/export', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const format = c.req.query('format');
  if (format !== 'md' && format !== 'docx' && format !== 'html' && format !== 'pdf') throw badRequest('Unbekanntes Format.');
  await flushPage(id);
  const page = await repo.getPage(db, ctx.projectId, id);
  if (!page) throw notFound();
  const [content] = await db.select({ state: schema.docContent.state }).from(schema.docContent).where(eq(schema.docContent.pageId, id));
  // ADR 0129: Einbettungen eingefroren – mit Datum, Quelle und den Rechten der exportierenden Person
  const today = todayIn(config.timeZone);
  const frozen = await freezeEmbeds(stateToJson(content?.state ?? null), (a) => embeds.frozen(ctx as Parameters<typeof embeds.frozen>[0], a, today));
  // ADR 0136: Seitenverweise mit den Rechten der exportierenden Person auflösen
  const visible = new Map((await repo.pages(db, ctx.projectId, ctx.access)).map((p) => [p.id, p]));
  const json = withNoteMetadata(resolvePageLinks(frozen, (pid) => {
    const p = visible.get(pid);
    return p ? { title: p.title, href: `/p/${ctx.projectId}/notizen?seite=${p.id}` } : null;
  }), page);
  const disposition = (ext: string) => `attachment; filename*=UTF-8''${encodeURIComponent(fileName(page.title, ext))}`;
  const common = { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
  if (format === 'md') {
    return new Response(jsonToMarkdown(json, page.title), { headers: { ...common, 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': disposition('md') } });
  }
  if (format === 'html') {
    // Für „Drucken als PDF“ im Browser – als Text, nie als ausführbares Dokument dieser Herkunft
    // 0.309: with colour, logo and footer line of the project (corporate design)
    const b = await docBrand(ctx.projectId);
    return c.json({ title: page.title, html: jsonToHtml(json), brand: { color: b.color, logo: b.logoUri, footer: b.footer } });
  }
  const brand = await docBrand(ctx.projectId);
  const buf = await jsonToDocx(json, page.title, async (src) => {
    const m = /^\/api\/doc-assets\/([0-9a-f-]{36})$/.exec(src);
    if (!m) return null;
    const [a] = await db.select().from(schema.docAsset).where(and(eq(schema.docAsset.projectId, ctx.projectId), eq(schema.docAsset.id, m[1]!)));
    const type = a?.mime === 'image/png' ? 'png' : a?.mime === 'image/jpeg' ? 'jpg' : a?.mime === 'image/gif' ? 'gif' : null;
    if (!a || !type) return null;
    return { data: await readAll((await storage.open(a.storageKey)).stream), type };
  }, config.publicUrl, brand);
  if (format === 'pdf') {
    // 0.309: PDF from the same Word file (LibreOffice on the server); without it the browser's „Drucken“ remains
    const { toPdf } = await import('../../platform/office.js');
    const pdf = await toPdf(new Uint8Array(buf), 'docx');
    if (!pdf.ok) throw new AppError(422, 'unprocessable', pdf.reason === 'unavailable' ? 'PDF ist auf diesem Server nicht eingerichtet – bitte „Drucken / als PDF sichern“ verwenden.' : 'Das PDF ließ sich nicht erzeugen – bitte „Drucken / als PDF sichern“ verwenden.');
    return new Response(new Uint8Array(pdf.pdf), { headers: { ...common, 'content-type': 'application/pdf', 'content-disposition': disposition('pdf') } });
  }
  return new Response(new Uint8Array(buf), {
    headers: { ...common, 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'content-disposition': disposition('docx') },
  });
});

/** Projektinsel W11: Aufgabe aus markiertem Text (eine Operation, Notiz als Anlass verknüpft) */
docsRoutes.post('/pages/:id/task', async (c) => {
  const { ctx, id } = await pageCtx(c);
  const r = await service.taskFromText(ctx, id, await parseJson(c, pageTaskInput));
  return c.json(r.body, r.status);
});

/* ---------- ADR 0137: Wiki-Paket (Export/Import) ---------- */

const rootOf = (c: Context<AppEnv>) => {
  const r = c.req.query('root');
  if (!r || r === 'all') return null;
  if (!uuid.test(r)) throw badRequest('Unbekannte Seite.');
  return r;
};

docsRoutes.get('/projects/:pid/pages/package/preview', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  return c.json(await pkg.packagePreview(ctx, rootOf(c)));
});

docsRoutes.get('/projects/:pid/pages/package', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const root = rootOf(c);
  if (root) await flushPage(root);
  const r = await pkg.exportPackage(ctx, root);
  return new Response(new Blob([new Uint8Array(r.zip)]), {
    headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
  });
});

docsRoutes.get('/projects/:pid/pages/collection', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const root = rootOf(c);
  const r = await pkg.collection(ctx, root, c.req.query('format') === 'docx' ? 'docx' : 'pdf');
  return new Response(new Blob([r.data]), { headers: { 'content-type': r.type, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
});

/** Import: Datei roh hochladen (`x-werft-upload`, Name in `x-file-name`); `preview=1` liest nur */
docsRoutes.post('/projects/:pid/pages/import', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > 50 * 1024 * 1024) throw badRequest('Die Datei ist zu groß (höchstens 50 MB).');
  const name = decodeURIComponent(c.req.header('x-file-name') ?? 'import');
  const body = new Uint8Array(await c.req.arrayBuffer());
  if (!body.byteLength) throw badRequest('Die Datei ist leer.');
  const parsed = await pkg.parseUpload(body, name);
  if (c.req.query('preview') === '1') return c.json(await pkg.importPreview(ctx, parsed));
  const opId = c.req.query('opId') ?? '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(opId)) throw badRequest('opId fehlt.');
  const parent = c.req.query('parent') || null;
  if (parent && !uuid.test(parent)) throw badRequest('Unbekannte Seite.');
  const area = c.req.query('area') || null;
  if (area && !uuid.test(area)) throw badRequest('Unbekannter Bereich.');
  const r = await pkg.importPages(ctx, parsed, { opId, parentId: parent, areaId: area, onExisting: c.req.query('existing') === 'copy' ? 'copy' : 'skip', sha256: createHash('sha256').update(body).digest('hex') });
  return c.json(r.body, r.status);
});
