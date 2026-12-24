import { docBrand } from './brand.js';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path/posix';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { marked } from 'marked';
import type { JSONContent } from '@tiptap/core';
import { generateJSON } from '@tiptap/html/server';
import { keyBetween, todayIn } from '@werft/domain';
import type { PageDto } from '@werft/contracts';
import { pageMetadataSchema } from '@werft/contracts';
import { withNoteMetadata } from './noteMetadata.js';
import { matchesVideo } from './assets.js';
import { config } from '../../app/config.js';
import { AppError, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { assertArea } from '../areas/service.js';
import { ctxSees } from '../access/service.js';
import * as embeds from '../embeds/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import * as repo from './repository.js';
import { docExtensions, freezeEmbeds, jsonToHtml, jsonToMarkdown, jsonToState, jsonToText, pageRefsOf, resolvePageLinks, sanitize, stateToJson } from './richtext.js';
import { syncPageRefs } from './service.js';

/**
 * ADR 0137 (Briefing Paket E, Stufe 4): portables Wiki-Paket. Eine Seite, ein Teilbaum oder alle sichtbaren Seiten als
 * ZIP mit lesbarem Markdown (relative Links, Bilder), dem verlustfreien Werft-Inhalt je Seite (`.json`) und einem
 * Manifest. Exportiert wird nur, was die ausführende Person sieht (Einbettungen eingefroren, Verweise auf Nicht-
 * Sichtbares neutral). Import mit Vorschau: Struktur, Bilder, Konflikte (schon importiert) und Nicht-Unterstütztes
 * vor dem Anlegen; Wiederholung erzeugt keine unbemerkten Duplikate. Markdown-Dateien einzeln gehen ebenfalls.
 */
type Ctx = ProjectCtx & { role: string };
const { docPage, docContent, docAsset } = schema;
export const PACKAGE_FORMAT = 'werft-wiki';
export const PACKAGE_VERSION = 1;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_UNZIPPED = 200 * 1024 * 1024;
const MAX_ENTRIES = 3000;
const MAX_PAGES = 1000;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' };
const ASSET = /^\/api\/doc-assets\/([0-9a-f-]{36})$/;

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Seite';

type Manifest = {
  format: typeof PACKAGE_FORMAT;
  formatVersion: number;
  packageId: string;
  exportedAt: string;
  project: string;
  root: string | null;
  /** `mdHash` (0.142): Prüfsumme des exportierten Markdowns – weicht sie ab, wurde die Seite in Markdown bearbeitet */
  pages: { id: string; title: string; parentId: string | null; md: string; json: string; mdHash?: string; noteDate?: string | null; tags?: string[] }[];
  assets: { id: string; file: string; mime: string }[];
  excluded: string[];
};

/* ---------- Export ---------- */

async function scope(ctx: Ctx, rootId: string | null): Promise<PageDto[]> {
  const visible = await repo.pages(db, ctx.projectId, ctx.access);
  if (!rootId) return visible;
  if (!visible.some((p) => p.id === rootId)) throw notFound();
  const ids = new Set(await repo.subtree(db, ctx.projectId, rootId));
  // nur sichtbare Seiten, deren Ober-Seite mitkommt (sonst würde der Baum Lücken bekommen)
  const keep = new Map<string, PageDto>();
  for (const p of visible.filter((x) => ids.has(x.id)).sort((a, b) => depthOf(visible, a) - depthOf(visible, b))) if (p.id === rootId || (p.parentId && keep.has(p.parentId))) keep.set(p.id, p);
  return [...keep.values()];
}
const depthOf = (all: PageDto[], p: PageDto) => {
  const byId = new Map(all.map((x) => [x.id, x]));
  let d = 0;
  let cur = p.parentId;
  while (cur && d < 50) (d++, (cur = byId.get(cur)?.parentId ?? null));
  return d;
};

export async function packagePreview(ctx: Ctx, rootId: string | null) {
  const pages = await scope(ctx, rootId);
  const contents = pages.length ? await db.select({ pageId: docContent.pageId, state: docContent.state }).from(docContent).where(inArray(docContent.pageId, pages.map((p) => p.id))) : [];
  let embedsN = 0;
  const assetIds = new Set<string>();
  for (const c of contents) {
    const walk = (n: JSONContent) => {
      if (n.type === 'werftEmbed') embedsN++;
      if ((n.type === 'image' || n.type === 'video') && typeof n.attrs?.src === 'string') {
        const m = ASSET.exec(n.attrs.src);
        if (m) assetIds.add(m[1]!);
      }
      (n.content ?? []).forEach(walk);
    };
    walk(stateToJson(c.state));
  }
  const assets = assetIds.size ? await db.select({ size: docAsset.size }).from(docAsset).where(and(eq(docAsset.projectId, ctx.projectId), inArray(docAsset.id, [...assetIds]))) : [];
  return { pages: pages.length, images: assets.length, bytes: assets.reduce((n, a) => n + Number(a.size), 0), embeds: embedsN, excluded: ['comments', 'versions', 'trash', 'hidden'] as const };
}

export async function exportPackage(ctx: Ctx, rootId: string | null): Promise<{ name: string; zip: Uint8Array }> {
  const pages = await scope(ctx, rootId);
  if (!pages.length) throw unprocessable('Es gibt hier keine Seite zum Exportieren.');
  const byId = new Map(pages.map((p) => [p.id, p]));
  const today = todayIn(config.timeZone);
  // Dateinamen: Baum als Ordner, gleiche Titel unterscheidbar
  const filePath = new Map<string, string>();
  const usedNames = new Set<string>();
  const ordered = [...pages].sort((a, b) => depthOf(pages, a) - depthOf(pages, b) || a.position.localeCompare(b.position));
  for (const p of ordered) {
    const dir = p.parentId && filePath.has(p.parentId) ? filePath.get(p.parentId)!.replace(/\.md$/, '') : 'seiten';
    let base = `${dir}/${safeName(p.title)}`;
    let n = 2;
    while (usedNames.has(base.toLowerCase())) base = `${dir}/${safeName(p.title)} (${n++})`;
    usedNames.add(base.toLowerCase());
    filePath.set(p.id, `${base}.md`);
  }
  const zip: Zippable = {};
  const contents = await db.select({ pageId: docContent.pageId, state: docContent.state }).from(docContent).where(inArray(docContent.pageId, pages.map((p) => p.id)));
  const stateOf = new Map(contents.map((c) => [c.pageId, c.state]));
  const allVisible = new Map((await repo.pages(db, ctx.projectId, ctx.access)).map((p) => [p.id, p]));
  // 1. Inhalte (Einbettungen eingefroren, Verweise außerhalb des Pakets aufgelöst) und benutzte Bilder
  const jsonOf = new Map<string, JSONContent>();
  const used = new Set<string>();
  for (const p of ordered) {
    const frozen = await freezeEmbeds(stateToJson(stateOf.get(p.id) ?? null), (a) => embeds.frozen(ctx as Parameters<typeof embeds.frozen>[0], a, today));
    const json = resolvePageLinksPartial(frozen, (pid) => byId.has(pid), (pid) => {
      const t = allVisible.get(pid);
      return t ? { title: t.title, href: `/p/${ctx.projectId}/notizen?seite=${t.id}` } : null;
    });
    const walk = (n: JSONContent) => {
      const m = (n.type === 'image' || n.type === 'video') && typeof n.attrs?.src === 'string' ? ASSET.exec(n.attrs.src) : null;
      if (m) used.add(m[1]!);
      (n.content ?? []).forEach(walk);
    };
    walk(json);
    jsonOf.set(p.id, json);
  }
  // 2. Bilder (nur dieses Projekts)
  const assets = new Map<string, { file: string; mime: string }>();
  if (used.size) {
    for (const a of await db.select().from(docAsset).where(and(eq(docAsset.projectId, ctx.projectId), inArray(docAsset.id, [...used])))) {
      const file = `bilder/${a.id}.${EXT[a.mime] ?? 'bin'}`;
      assets.set(a.id, { file, mime: a.mime });
      zip[file] = new Uint8Array(await readAll((await files.open(a.storageKey)).stream));
    }
  }
  // 3. Seiten: lesbares Markdown mit relativen Links und Bildern, daneben der verlustfreie Inhalt
  const mdHash = new Map<string, string>();
  for (const p of ordered) {
    const json = jsonOf.get(p.id)!;
    const from = path.dirname(filePath.get(p.id)!);
    const readable = resolvePageLinks(json, (pid) => {
      const t = byId.get(pid);
      return t ? { title: t.title, href: encodeURI(path.relative(from, filePath.get(pid)!)) } : null;
    });
    const md = jsonToMarkdown(withNoteMetadata(rewriteImages(readable, (id) => (assets.has(id) ? encodeURI(path.relative(from, assets.get(id)!.file)) : '')), p), p.title);
    zip[filePath.get(p.id)!] = strToU8(md);
    mdHash.set(p.id, sha(md));
    zip[filePath.get(p.id)!.replace(/\.md$/, '.werft.json')] = strToU8(JSON.stringify(json));
  }
  const manifest: Manifest = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_VERSION,
    packageId: randomUUID(),
    exportedAt: new Date().toISOString(),
    project: (await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, ctx.projectId)))[0]?.name ?? '',
    root: rootId,
    pages: ordered.map((p) => ({ id: p.id, title: p.title, noteDate: p.noteDate, tags: p.tags, parentId: p.parentId && byId.has(p.parentId) ? p.parentId : null, md: filePath.get(p.id)!, json: filePath.get(p.id)!.replace(/\.md$/, '.werft.json'), mdHash: mdHash.get(p.id) })),
    assets: [...assets.entries()].map(([id, a]) => ({ id, file: a.file, mime: a.mime })),
    excluded: ['Kommentare', 'Fassungen', 'Papierkorb', 'nicht sichtbare Seiten', 'Einbettungen nur als Stand vom Export'],
  };
  zip['werft-wiki.json'] = strToU8(JSON.stringify(manifest, null, 2));
  zip['LIESMICH.md'] = strToU8(
    `# Wiki-Paket aus Werft\n\n- **Lesen:** die Markdown-Dateien unter \`seiten/\` (relative Links, Bilder unter \`bilder/\`).\n- **Wieder importieren:** das ganze ZIP in Werft unter Notizen › Importieren hochladen – die \`.werft.json\`-Dateien tragen den vollständigen Inhalt.\n\nNicht enthalten: ${manifest.excluded.join(', ')}.\n\nExportiert am ${today} – ${pages.length} Seiten, ${manifest.assets.length} Bilder.\n`,
  );
  const root = rootId ? byId.get(rootId)?.title : null;
  return { name: `${safeName(root ?? 'Wiki')}.zip`, zip: zipSync(zip, { level: 6 }) };
}

/** Verweise innerhalb des Pakets behalten (ID), alle anderen auflösen */
function resolvePageLinksPartial(json: JSONContent, inPackage: (id: string) => boolean, resolve: (id: string) => { title: string; href: string | null } | null): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    if (n.type === 'werftPageLink') {
      const id = String(n.attrs?.pageId);
      if (inPackage(id)) return n;
      return resolvePageLinks({ type: 'doc', content: [{ type: 'paragraph', content: [n] }] }, resolve).content![0]!.content![0]!;
    }
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  return walk(json);
}

function rewriteImages(json: JSONContent, to: (assetId: string) => string): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    if ((n.type === 'image' || n.type === 'video') && typeof n.attrs?.src === 'string') {
      const m = ASSET.exec(n.attrs.src);
      return m ? { ...n, attrs: { ...n.attrs, src: to(m[1]!) } } : n;
    }
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  return walk(json);
}

async function readAll(stream: ReadableStream): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array);
  }
  return Buffer.concat(chunks);
}

/* ---------- Import ---------- */

export type ParsedPage = { key: string; title: string; parentKey: string | null; json: JSONContent; sourceKey: string | null; noteDate?: string | null; tags?: string[] };
export type Parsed = { format: 'werft' | 'markdown' | 'html' | 'docx'; packageId: string | null; pages: ParsedPage[]; images: Map<string, { data: Uint8Array; mime: string }>; warnings: string[]; unsupported: string[] };

/** Markdown → Seiteninhalt (über HTML und das Schema; Unbekanntes fällt weg, wird aber gemeldet) */
/**
 * N08 (0.142): relative Verweise in Markdown-Paketen. `pageOf` löst eine Datei im Paket (normalisierter Pfad, ohne
 * Fragment) auf den Schlüssel der importierten Seite auf; daraus wird ein `werftPageLink` (neue ID beim Anlegen).
 * Nicht auflösbare Ziele bleiben lesbar („Text (Ziel)“) und werden in der Vorschau einzeln gemeldet.
 */
export type LinkResolver = { dir: string; pageOf: (file: string) => string | null; unresolved: (href: string) => void };

export function markdownToJson(md: string, report: (msg: string) => void, links?: LinkResolver): JSONContent {
  if (/<script|<iframe|<object|<embed/i.test(md)) report('script');
  const body = md.replace(/^# .*\n+/, '');
  const renderer = new marked.Renderer();
  const baseLink = renderer.link.bind(renderer);
  renderer.link = function (token) {
    const href = token.href ?? '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return baseLink(token);
    const text = this.parser.parseInline(token.tokens);
    const file = (() => {
      try {
        return path.normalize(path.join(links?.dir ?? '.', decodeURIComponent(href.split('#')[0]!.split('?')[0]!)));
      } catch {
        return null;
      }
    })();
    const key = file && !file.startsWith('..') && links ? links.pageOf(file) : null;
    if (key) return `<span data-werft-page="" data-page-id="${escapeAttr(key)}"></span>`;
    links?.unresolved(href);
    return `${text} (${escapeAttr(href)})`;
  };
  const base = renderer.list.bind(renderer);
  renderer.list = function (token) {
    if (!token.items.some((i) => i.task)) return base(token);
    const items = token.items.map((i) => `<li data-type="taskItem" data-checked="${i.checked ? 'true' : 'false'}"><p>${this.parser.parseInline(i.tokens.flatMap((t) => ('tokens' in t && t.type === 'text' ? (t.tokens ?? []) : [t])).filter((t) => t.type !== 'checkbox'))}</p></li>`);
    return `<ul data-type="taskList">${items.join('')}</ul>`;
  };
  return htmlToJson(marked.parse(body, { async: false, renderer }) as string, report);
}

const sha = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 32);
const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML → Seiteninhalt nach dem Schema; Skripte, Formulare, fremde Bilder fallen weg */
export function htmlToJson(html: string, report: (msg: string) => void): JSONContent {
  if (/<(script|iframe|object|embed|form)\b/i.test(html)) report('active');
  const cleaned = html.replace(/<(script|style|iframe|object|embed|form)\b[\s\S]*?<\/\1>/gi, '').replace(/<(script|iframe|object|embed)\b[^>]*>/gi, '');
  return generateJSON(cleaned, docExtensions) as JSONContent;
}

/** Bilder im Inhalt: Pfad im Paket bzw. data:-URI → Platzhalter `pkg:<schlüssel>`; Externes fällt weg (gemeldet) */
function collectImages(json: JSONContent, base: string, images: Parsed['images'], zipFiles: Record<string, Uint8Array> | null, report: (msg: string) => void): JSONContent {
  const walk = (n: JSONContent): JSONContent[] => {
    if ((n.type === 'image' || n.type === 'video')) {
      const src = String(n.attrs?.src ?? '');
      if (src.startsWith('pkg:')) return [n];
      const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(src);
      if (data) {
        const key = `data/${createHash('sha256').update(data[2]!).digest('hex').slice(0, 16)}`;
        images.set(key, { data: Buffer.from(data[2]!, 'base64'), mime: data[1]! });
        return [{ ...n, attrs: { ...n.attrs, src: `pkg:${key}` } }];
      }
      if (zipFiles && !/^[a-z]+:/i.test(src) && !src.startsWith('/')) {
        const file = path.normalize(path.join(base, decodeURI(src)));
        const ext = file.split('.').pop()?.toLowerCase() ?? '';
        if (!file.startsWith('..') && zipFiles[file] && MIME[ext]) {
          if (MIME[ext]!.startsWith('video/') && !matchesVideo(MIME[ext]!, zipFiles[file]!.subarray(0, 4096))) { report('external-image'); return []; }
          images.set(file, { data: zipFiles[file]!, mime: MIME[ext]! });
          return [{ ...n, attrs: { ...n.attrs, src: `pkg:${file}` } }];
        }
      }
      if (ASSET.test(src)) return [n];
      report('external-image');
      return [];
    }
    if (!n.content) return [n];
    return [{ ...n, content: n.content.flatMap(walk) }];
  };
  return walk(json)[0]!;
}

function unzipSafely(body: Uint8Array): Record<string, Uint8Array> {
  let entries = 0;
  let total = 0;
  const out = unzipSync(body, {
    filter: (f) => {
      entries++;
      total += f.originalSize;
      if (entries > MAX_ENTRIES || total > MAX_UNZIPPED) throw new AppError(422, 'unprocessable', 'Das Paket ist zu groß (zu viele oder zu große Dateien).');
      const n = path.normalize(f.name);
      // keine absoluten Pfade, kein Ausbrechen, keine verschachtelten Archive
      if (f.name.includes('\\') || n.startsWith('/') || n.startsWith('..') || /\.(zip|jar|7z|rar)$/i.test(n)) return false;
      return !f.name.endsWith('/');
    },
  });
  return out;
}

/** Datei bzw. Paket lesen (ohne zu schreiben) */
export async function parseUpload(body: Uint8Array, name: string): Promise<Parsed> {
  if (body.byteLength > MAX_BYTES) throw new AppError(413, 'unprocessable', 'Die Datei ist zu groß (höchstens 50 MB).');
  const warnings: string[] = [];
  const unsupported = new Set<string>();
  const report = (m: string) => unsupported.add(m);
  const images: Parsed['images'] = new Map();
  const lower = name.toLowerCase();
  const isZip = body[0] === 0x50 && body[1] === 0x4b;
  if (isZip && !lower.endsWith('.docx')) {
    const zf = unzipSafely(body);
    const manifestRaw = zf['werft-wiki.json'];
    if (manifestRaw) {
      const m = JSON.parse(strFromU8(manifestRaw)) as Manifest;
      if (m.format !== PACKAGE_FORMAT || m.formatVersion > PACKAGE_VERSION) throw unprocessable('Dieses Paket stammt aus einer neueren oder unbekannten Fassung.');
      const known = new Set(m.pages.map((p) => p.id));
      const byMd = new Map(m.pages.map((p) => [path.normalize(p.md), p.id]));
      const pages: ParsedPage[] = [];
      for (const p of m.pages.slice(0, MAX_PAGES)) {
        const metadata = pageMetadataSchema.safeParse({ noteDate: p.noteDate ?? null, tags: p.tags ?? [] });
        if (!metadata.success) throw unprocessable('Ungültiges Notizdatum oder ungültige Tags im Paket.');
        const raw = zf[p.json] ?? null;
        let json: JSONContent;
        // N08: Export → in Markdown bearbeitet → Import: dann gilt das Markdown (mit aufgelösten Verweisen), nicht der alte Stand
        const edited = !!(raw && p.mdHash && zf[p.md] && sha(strFromU8(zf[p.md]!)) !== p.mdHash);
        if (edited) warnings.push(`edited:${p.title}`);
        if (raw && !edited) json = sanitize(JSON.parse(strFromU8(raw)) as JSONContent);
        else if (zf[p.md]) {
          let md = strFromU8(zf[p.md]!);
          // Die unveränderte exportierte Angabenzeile steht bereits im Manifest. Beim Bearbeiten des
          // übrigen Markdowns nicht zusätzlich als normalen Seiteninhalt importieren.
          if (metadata.data.noteDate || metadata.data.tags.length) {
            const prefix = jsonToMarkdown(withNoteMetadata({ type: 'doc', content: [] }, metadata.data), p.title);
            if (md.startsWith(prefix)) md = `# ${p.title}\n\n${md.slice(prefix.length).trimStart()}`;
          }
          json = markdownToJson(md, report, { dir: path.dirname(p.md), pageOf: (f) => byMd.get(f) ?? null, unresolved: (h) => warnings.push(`link:${p.title}:${h}`) });
        }
        else {
          warnings.push(`missing:${p.title}`);
          continue;
        }
        // Bilder aus dem Paket (verlustfreier Inhalt zeigt auf /api/doc-assets/<id>)
        const byAsset = new Map(m.assets.map((a) => [a.id, a]));
        const mapAssets = (n: JSONContent): JSONContent => {
          if ((n.type === 'image' || n.type === 'video')) {
            const am = ASSET.exec(String(n.attrs?.src ?? ''));
            const a = am ? byAsset.get(am[1]!) : undefined;
            if (a && zf[a.file] && MIME[a.file.split('.').pop()!.toLowerCase()]) {
              const mime = MIME[a.file.split('.').pop()!.toLowerCase()]!;
              if (mime !== a.mime || (mime.startsWith('video/') && !matchesVideo(mime, zf[a.file]!.subarray(0, 4096)))) throw unprocessable('Ungültige Mediendatei im Paket.');
              images.set(a.file, { data: zf[a.file]!, mime });
              return { ...n, attrs: { ...n.attrs, src: `pkg:${a.file}` } };
            }
          }
          return n.content ? { ...n, content: n.content.map(mapAssets) } : n;
        };
        json = collectImages(mapAssets(json), path.dirname(p.md), images, zf, report);
        pages.push({ key: p.id, title: p.title, parentKey: p.parentId && known.has(p.parentId) ? p.parentId : null, json, sourceKey: `${m.packageId}:${p.id}`, ...metadata.data });
      }
      if (m.pages.length > MAX_PAGES) warnings.push('too-many');
      return { format: 'werft', packageId: m.packageId, pages, images, warnings, unsupported: [...unsupported] };
    }
    // fremdes ZIP mit Markdown-Dateien: Ordner = Baum
    const mds = Object.keys(zf).filter((k) => /\.(md|markdown)$/i.test(k)).sort();
    if (!mds.length) throw unprocessable('Im Paket wurden keine Markdown-Dateien gefunden.');
    const pages: ParsedPage[] = [];
    const keyOfDir = new Map<string, string>();
    const taken = new Set(mds.slice(0, MAX_PAGES).map((f) => path.normalize(f)));
    for (const f of mds.slice(0, MAX_PAGES)) {
      const md = strFromU8(zf[f]!);
      const title = /^# (.+)$/m.exec(md)?.[1]?.trim() || path.basename(f).replace(/\.(md|markdown)$/i, '');
      const dir = path.dirname(f);
      const parentKey = keyOfDir.get(dir) ?? keyOfDir.get(path.dirname(dir) + '/' + path.basename(dir)) ?? null;
      // Verweis auf eine Datei des Pakets → Seitenverweis (Ordnerverweis: gleichnamige .md bzw. index.md/README.md darin)
      const pageOf = (target: string) => {
        for (const c of [target, `${target}.md`, `${target}.markdown`, `${target.replace(/\/$/, '')}.md`, path.join(target, 'index.md'), path.join(target, 'README.md')]) if (taken.has(path.normalize(c))) return path.normalize(c);
        return null;
      };
      const json = collectImages(markdownToJson(md, report, { dir, pageOf, unresolved: (h) => warnings.push(`link:${title.slice(0, 80)}:${h}`) }), dir, images, zf, report);
      pages.push({ key: f, title: title.slice(0, 200), parentKey: parentKey !== f ? parentKey : null, json, sourceKey: null });
      keyOfDir.set(f.replace(/\.(md|markdown)$/i, ''), f);
    }
    // Ober-Seite = gleichnamige Datei neben dem Ordner
    for (const p of pages) if (!p.parentKey) p.parentKey = keyOfDir.get(path.dirname(p.key)) ?? null;
    return { format: 'markdown', packageId: null, pages, images, warnings, unsupported: [...unsupported] };
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
    const md = new TextDecoder().decode(body);
    const title = /^# (.+)$/m.exec(md)?.[1]?.trim() || name.replace(/\.(md|markdown|txt)$/i, '');
    return { format: 'markdown', packageId: null, pages: [{ key: name, title: title.slice(0, 200), parentKey: null, json: collectImages(markdownToJson(md, report, { dir: '.', pageOf: () => null, unresolved: (h) => warnings.push(`link:${title.slice(0, 80)}:${h}`) }), '.', images, null, report), sourceKey: null }], images, warnings, unsupported: [...unsupported] };
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const html = new TextDecoder().decode(body);
    const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || /<h1[^>]*>([^<]*)<\/h1>/i.exec(html)?.[1]?.trim() || name.replace(/\.html?$/i, '');
    return { format: 'html', packageId: null, pages: [{ key: name, title: title.slice(0, 200), parentKey: null, json: collectImages(htmlToJson(html, report), '.', images, null, report), sourceKey: null }], images, warnings, unsupported: [...unsupported] };
  }
  if (lower.endsWith('.docx')) {
    const mammoth = await import('mammoth');
    const r = await mammoth.convertToHtml({ buffer: Buffer.from(body) }, { convertImage: mammoth.images.imgElement(async (img) => ({ src: `data:${img.contentType};base64,${await img.readAsBase64String()}` })) });
    if (r.messages.some((m) => m.type === 'warning')) report('docx-formatting');
    const title = /<h1[^>]*>([^<]*)<\/h1>/i.exec(r.value)?.[1]?.trim() || name.replace(/\.docx$/i, '');
    return { format: 'docx', packageId: null, pages: [{ key: name, title: title.slice(0, 200), parentKey: null, json: collectImages(htmlToJson(r.value, report), '.', images, null, report), sourceKey: null }], images, warnings, unsupported: [...unsupported] };
  }
  throw unprocessable('Unterstützt werden Werft-Pakete (ZIP), Markdown, HTML und Word (.docx).');
}

/** Bereits importierte Seiten (gleiches Paket) – Wiederholung soll keine unbemerkten Duplikate erzeugen */
async function alreadyImported(q: Tx | typeof db, projectId: string, keys: string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map();
  const rows = await q.select({ id: docPage.id, key: docPage.importKey }).from(docPage).where(and(eq(docPage.projectId, projectId), inArray(docPage.importKey, keys), isNotNull(docPage.importKey)));
  return new Map(rows.filter((r) => !!r.key).map((r) => [r.key!, r.id]));
}

export async function importPreview(ctx: Ctx, parsed: Parsed) {
  const existing = await alreadyImported(db, ctx.projectId, parsed.pages.map((p) => p.sourceKey).filter((k): k is string => !!k));
  const depth = (p: ParsedPage) => {
    let d = 0;
    let cur = p.parentKey;
    while (cur && d < 30) (d++, (cur = parsed.pages.find((x) => x.key === cur)?.parentKey ?? null));
    return d;
  };
  return {
    format: parsed.format,
    pages: parsed.pages.map((p) => ({ key: p.key, title: p.title, depth: depth(p), existing: !!(p.sourceKey && existing.has(p.sourceKey)) })),
    images: parsed.images.size,
    existing: existing.size,
    warnings: parsed.warnings,
    unsupported: parsed.unsupported,
  };
}

export async function importPages(ctx: Ctx, parsed: Parsed, input: { opId: string; parentId: string | null; areaId: string | null; onExisting: 'skip' | 'copy'; sha256: string }) {
  if (ctx.role === 'guest' || (ctx.access?.stage && ctx.access.stage !== 'edit')) throw new AppError(403, 'forbidden', 'Importieren dürfen Leitung und Mitglieder mit „Bearbeiten“.');
  const stored: string[] = [];
  try {
    const r = await runOperation<{ created: number; skipped: number; images: number; rootIds: string[] }>(
      { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'pages.import', request: { projectId: ctx.projectId, parentId: input.parentId, areaId: input.areaId, onExisting: input.onExisting, sha256: input.sha256 } },
      201,
      async (tx) => {
        await tx.execute(sqlLock(ctx.projectId));
        if (input.parentId) {
          const p = await repo.getPage(tx, ctx.projectId, input.parentId);
          if (!p || p.archivedAt || !ctxSees(ctx, p.areaId)) throw unprocessable('Diese Seite gibt es nicht mehr.', { parentId: ['unbekannt'] });
        }
        const areaId = input.parentId ? null : await assertArea(tx, ctx, input.areaId);
        const existing = input.onExisting === 'skip' ? await alreadyImported(tx, ctx.projectId, parsed.pages.map((p) => p.sourceKey).filter((k): k is string => !!k)) : new Map<string, string>();
        // neue IDs; schon Importiertes bleibt (Verweise zeigen auf die vorhandene Seite)
        const idOf = new Map<string, string>();
        for (const p of parsed.pages) idOf.set(p.key, (p.sourceKey && existing.get(p.sourceKey)) || randomUUID());
        const create = parsed.pages.filter((p) => !(p.sourceKey && existing.has(p.sourceKey)));
        // Bilder ablegen (einmal je Datei)
        const assetId = new Map<string, string>();
        for (const [key, img] of parsed.images) {
          const id = randomUUID();
          const storageKey = `${ctx.workspaceId}/${id}`;
          await files.storeBuffer(img.data, storageKey);
          stored.push(storageKey);
          assetId.set(key, id);
        }
        // Seiten in Baum-Reihenfolge anlegen
        const done = new Set<string>();
        const lastPos = new Map<string | null, string>();
        const siblingsEnd = async (parent: string | null) => {
          if (lastPos.has(parent)) return lastPos.get(parent)!;
          const rows = await tx.select({ position: docPage.position }).from(docPage).where(and(eq(docPage.projectId, ctx.projectId), parent ? eq(docPage.parentId, parent) : isNullParent()));
          const max = rows.map((r) => r.position).sort().at(-1) ?? null;
          return max ?? '';
        };
        const roots: string[] = [];
        let guard = 0;
        while (done.size < create.length && guard++ < 1000) {
          const ready = create.filter((p) => !done.has(p.key) && (!p.parentKey || !create.some((x) => x.key === p.parentKey) || done.has(p.parentKey)));
          if (!ready.length) break;
          for (const p of ready) {
            const parent = p.parentKey && idOf.has(p.parentKey) ? idOf.get(p.parentKey)! : input.parentId;
            const before = await siblingsEnd(parent);
            const position = keyBetween(before || null, null);
            lastPos.set(parent, position);
            const id = idOf.get(p.key)!;
            const top = parent === null;
            await tx.insert(docPage).values({ id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId: parent, areaId: top ? areaId : null, title: p.title || 'Ohne Titel', noteDate: p.noteDate, tags: p.tags, position, createdBy: ctx.actor.id, updatedBy: ctx.actor.id, importKey: p.sourceKey });
            if (parent === input.parentId) roots.push(id);
            done.add(p.key);
          }
        }
        for (const p of create) {
          const id = idOf.get(p.key)!;
          const json = sanitize(remapImport(p.json, idOf, assetId));
          await tx.insert(docContent).values({ pageId: id, projectId: ctx.projectId, docId: randomUUID(), state: Buffer.from(jsonToState(json)), html: jsonToHtml(json), text: jsonToText(json) });
          await syncPageRefs(tx, ctx.projectId, id, pageRefsOf(json));
        }
        for (const [key, id] of assetId) {
          const img = parsed.images.get(key)!;
          const owner = create.find((p) => JSON.stringify(p.json).includes(`pkg:${key}`));
          if (!owner) continue;
          await tx.insert(docAsset).values({ id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, pageId: idOf.get(owner.key)!, mime: img.mime, size: img.data.byteLength, storageKey: `${ctx.workspaceId}/${id}`, uploaderId: ctx.actor.id });
        }
        for (const p of create) {
          const [row] = await tx.select().from(docPage).where(eq(docPage.id, idOf.get(p.key)!));
          await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'page.changed', actorId: ctx.actor.id, opId: input.opId, entityId: row!.id, payload: repo.toPageDto(row!), area: row!.areaId });
        }
        return { created: create.length, skipped: parsed.pages.length - create.length, images: assetId.size, rootIds: roots };
      },
    );
    if (r.replayed) for (const k of stored) await files.remove(k).catch(() => {});
    return r;
  } catch (e) {
    for (const k of stored) await files.remove(k).catch(() => {});
    throw e;
  }
}

/** Verweise (`werftPageLink`) auf neue IDs, Bilder auf neue Assets; Unbekanntes wird neutral */
function remapImport(json: JSONContent, idOf: Map<string, string>, assetId: Map<string, string>): JSONContent {
  const walk = (n: JSONContent): JSONContent | null => {
    if (n.type === 'werftPageLink') {
      const to = idOf.get(String(n.attrs?.pageId));
      return to ? { type: 'werftPageLink', attrs: { pageId: to } } : { type: 'text', text: 'Verweis auf eine nicht importierte Notiz' };
    }
    if ((n.type === 'image' || n.type === 'video')) {
      const src = String(n.attrs?.src ?? '');
      if (src.startsWith('pkg:')) {
        const id = assetId.get(src.slice(4));
        return id ? { ...n, attrs: { ...n.attrs, src: `/api/doc-assets/${id}` } } : null;
      }
      return null; // keine fremden Asset-Adressen übernehmen
    }
    if (n.type === 'werftEmbed') return { type: 'paragraph', content: [{ type: 'text', text: 'Eingebetteter Inhalt (nicht übernommen)' }] };
    return n.content ? { ...n, content: n.content.map(walk).filter((x): x is JSONContent => !!x) } : n;
  };
  return walk(json) ?? { type: 'doc', content: [{ type: 'paragraph' }] };
}

const isNullParent = () => isNull(docPage.parentId);
// derselbe Schlüssel wie beim Anlegen einzelner Seiten (`lockTree`)
const sqlLock = (projectId: string) => sql`select pg_advisory_xact_lock(hashtext(${`pages/${projectId}`}))`;

/* ---------- ADR 0138: Sammelausgabe (Lesen/Weitergabe) ---------- */

/**
 * Seite, Teilbaum oder alle sichtbaren Seiten als ein Dokument mit Inhaltsverzeichnis (Word; PDF über den gehärteten
 * Umwandler). Getrennt vom Paket zum Bearbeiten/Wiederherstellen: nur zum Lesen, ohne Rückweg.
 */
export async function collection(ctx: Ctx, rootId: string | null, format: 'docx' | 'pdf') {
  const { jsonToDocx } = await import('./richtext.js');
  const pages = await scope(ctx, rootId);
  if (!pages.length) throw unprocessable('Es gibt hier keine Seite für die Sammelausgabe.');
  const byId = new Map(pages.map((p) => [p.id, p]));
  const today = todayIn(config.timeZone);
  // Reihenfolge wie im Baum (Tiefensuche), Nummern 1, 1.1, …
  const kids = (parent: string | null) => pages.filter((p) => (parent ? p.parentId === parent : !p.parentId || !byId.has(p.parentId))).sort((a, b) => a.position.localeCompare(b.position));
  const order: { page: PageDto; num: string; depth: number }[] = [];
  const walk = (parent: string | null, prefix: string, depth: number) => kids(parent).forEach((p, i) => (order.push({ page: p, num: `${prefix}${i + 1}`, depth }), walk(p.id, `${prefix}${i + 1}.`, depth + 1)));
  walk(rootId && byId.has(rootId) ? (byId.get(rootId)!.parentId ?? null) : null, '', 0);
  if (rootId) order.splice(0, order.length, ...order.filter((o) => o.page.id === rootId || isBelow(pages, o.page, rootId)));
  const contents = await db.select({ pageId: docContent.pageId, state: docContent.state }).from(docContent).where(inArray(docContent.pageId, pages.map((p) => p.id)));
  const stateOf = new Map(contents.map((c) => [c.pageId, c.state]));
  const shift = (n: JSONContent): JSONContent => (n.type === 'heading' ? { ...n, attrs: { ...n.attrs, level: Math.min(3, Number(n.attrs?.level ?? 1) + 1) } } : n.content ? { ...n, content: n.content.map(shift) } : n);
  const content: JSONContent[] = [
    { type: 'paragraph', content: [{ type: 'text', text: `Stand ${today} · ${order.length} Seiten · Quelle: Werft`, marks: [{ type: 'italic' }] }] },
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Inhalt' }] },
    ...order.map((o) => ({ type: 'paragraph', content: [{ type: 'text', text: `${'    '.repeat(o.depth)}${o.num}  ${o.page.title}` }] })),
  ];
  for (const o of order) {
    const frozen = await freezeEmbeds(stateToJson(stateOf.get(o.page.id) ?? null), (a) => embeds.frozen(ctx as Parameters<typeof embeds.frozen>[0], a, today));
    const json = resolvePageLinks(frozen, (pid) => (byId.has(pid) ? { title: `${byId.get(pid)!.title} (${order.find((x) => x.page.id === pid)?.num ?? ''})`, href: null } : null));
    content.push({ type: 'horizontalRule' }, { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: `${o.num}  ${o.page.title}` }] }, ...((shift(withNoteMetadata(json, o.page)).content ?? []) as JSONContent[]));
  }
  const title = rootId ? byId.get(rootId)!.title : ((await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, ctx.projectId)))[0]?.name ?? 'Wiki');
  const docx = await jsonToDocx({ type: 'doc', content }, title, async (src) => {
    const m = ASSET.exec(src);
    if (!m) return null;
    const [a] = await db.select().from(docAsset).where(and(eq(docAsset.projectId, ctx.projectId), eq(docAsset.id, m[1]!)));
    const type = a?.mime === 'image/png' ? 'png' : a?.mime === 'image/jpeg' ? 'jpg' : a?.mime === 'image/gif' ? 'gif' : null;
    if (!a || !type) return null;
    return { data: await readAll((await files.open(a.storageKey)).stream), type };
  }, config.publicUrl, await docBrand(ctx.projectId));
  if (format === 'docx') return { name: `${safeName(title)}.docx`, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: new Uint8Array(docx) };
  const { toPdf } = await import('../../platform/office.js');
  const pdf = await toPdf(new Uint8Array(docx), 'docx');
  if (!pdf.ok) throw new AppError(422, 'unprocessable', pdf.reason === 'unavailable' ? 'PDF ist auf diesem Server nicht eingerichtet – bitte als Word herunterladen.' : 'Das PDF ließ sich nicht erzeugen – bitte als Word herunterladen.');
  return { name: `${safeName(title)}.pdf`, type: 'application/pdf', data: new Uint8Array(pdf.pdf) };
}

function isBelow(all: PageDto[], p: PageDto, rootId: string) {
  const byId = new Map(all.map((x) => [x.id, x]));
  let cur = p.parentId;
  while (cur) {
    if (cur === rootId) return true;
    cur = byId.get(cur)?.parentId ?? null;
  }
  return false;
}
