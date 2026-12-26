import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { zipSync, type Zippable } from 'fflate';
import type { SharedMaterialFile, SharedMaterialPage } from '@werft/contracts';
import { AppError, notFound, unprocessable } from '../../app/errors.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { currentRequest, requestContext } from '../../platform/request.js';
import { areaCondition, publicAccess, seesTool, stageOf } from '../access/service.js';
import { requireProject } from '../projects/policy.js';
import { upload } from '../files/service.js';
import { materialScopeOf } from './materialPolicy.js';
import { record, requirePass, resolve } from './service.js';

type Q = Tx | typeof db;
type Grant = NonNullable<Awaited<ReturnType<typeof resolve>>>;

export async function materialGrant(token: string, pass: string | undefined, right: 'view' | 'download' | 'upload', q: Q = db) {
  const r = await resolve(token, q);
  if (!r || (r.link.kind !== 'file' && r.link.kind !== 'folder')) throw notFound();
  requirePass(r, pass);
  if (!materialScopeOf(r.link)[right] || (right === 'upload' && r.link.kind !== 'folder')) throw notFound();
  return r;
}

/** Ancestors stop at the public root; sibling and former child IDs are indistinguishable from missing IDs. */
async function folderPath(q: Q, r: Grant, id: string): Promise<{ id: string; name: string }[]> {
  const access = await publicAccess(q, r.link.projectId, null);
  const path: { id: string; name: string }[] = [], seen = new Set<string>();
  let current: string | null = id;
  while (current && !seen.has(current) && seen.size < 64) {
    seen.add(current);
    const [f] = await q.select().from(s.folder).where(and(eq(s.folder.id, current), eq(s.folder.projectId, r.link.projectId), eq(s.folder.workspaceId, r.link.workspaceId)));
    if (!f || !access.sees(f.areaId)) throw notFound();
    path.unshift({ id: f.id, name: f.name });
    if (f.id === r.link.targetId) return path;
    current = f.parentId;
  }
  throw notFound();
}

const versionRows = (q: Q, versionId?: string | null) => q.select({ f: s.file, v: s.fileVersion }).from(s.file).innerJoin(s.fileVersion, and(eq(s.fileVersion.id, versionId ?? s.file.currentVersionId), eq(s.fileVersion.fileId, s.file.id)));
function fileDto(token: string, pass: string | undefined, r: Grant, row: { f: typeof s.file.$inferSelect; v: typeof s.fileVersion.$inferSelect }): SharedMaterialFile {
  const base = `/api/s/${token}/material/files/${row.f.id}`;
  const args = new URLSearchParams(pass ? { p: pass } : {});
  const url = (suffix = '', inline = false) => { const p = new URLSearchParams(args); if (inline) p.set('inline', '1'); return base + suffix + (p.size ? `?${p}` : ''); };
  return { id: row.f.id, name: row.f.name, mime: row.v.mime, size: Number(row.v.size), previewUrl: url('', true), officeUrl: url('/preview'), officePdfUrl: url('/preview.pdf'), downloadUrl: materialScopeOf(r.link).download ? url() : null };
}

export async function materialPage(token: string, pass: string | undefined, folder: string | undefined, offset: number): Promise<SharedMaterialPage> {
  const r = await materialGrant(token, pass, 'view');
  const access = await publicAccess(db, r.link.projectId, null);
  if (r.link.kind === 'file') {
    if (folder || offset) throw notFound();
    const rows = await versionRows(db, r.link.fileVersionId).where(and(eq(s.file.id, r.link.targetId), eq(s.file.projectId, r.link.projectId), isNull(s.file.deletedAt)));
    return { folders: [], files: rows.map(row => fileDto(token, pass, r, row)), path: [], next: null };
  }
  const id = folder ?? r.link.targetId;
  const path = await folderPath(db, r, id);
  // A single ordering pages folders and files together, including folders containing no files.
  const folders = await db.select({ id: s.folder.id, name: s.folder.name }).from(s.folder).where(and(eq(s.folder.projectId, r.link.projectId), eq(s.folder.parentId, id), areaCondition(access, s.folder.areaId))).orderBy(asc(s.folder.name), asc(s.folder.id)).limit(101).offset(offset);
  const folderCount = Number((await db.select({ n: sql<number>`count(*)` }).from(s.folder).where(and(eq(s.folder.projectId, r.link.projectId), eq(s.folder.parentId, id), areaCondition(access, s.folder.areaId))))[0]?.n ?? 0);
  const take = Math.max(0, 100 - Math.min(100, folders.length));
  const rows = folderCount <= offset + 100 ? await versionRows(db).where(and(eq(s.file.projectId, r.link.projectId), eq(s.file.folderId, id), isNull(s.file.deletedAt))).orderBy(asc(s.file.name), asc(s.file.id)).limit(take + 1).offset(Math.max(0, offset - folderCount)) : [];
  return { folders: folders.slice(0, 100), files: rows.slice(0, take).map(row => fileDto(token, pass, r, row)), path, next: folders.length > 100 || rows.length > take ? offset + 100 : null };
}

export async function materialFile(token: string, pass: string | undefined, id: string, download = false, audit = true) {
  const r = await materialGrant(token, pass, download ? 'download' : 'view');
  const [row] = await versionRows(db, r.link.kind === 'file' ? r.link.fileVersionId : null).where(and(eq(s.file.id, id), eq(s.file.projectId, r.link.projectId), eq(s.file.workspaceId, r.link.workspaceId), isNull(s.file.deletedAt)));
  if (!row) throw notFound();
  if (r.link.kind === 'file') { if (id !== r.link.targetId) throw notFound(); }
  else { if (!row.f.folderId) throw notFound(); await folderPath(db, r, row.f.folderId); }
  if (download && audit) await record(r.link.id, 'download');
  return { projectId: r.link.projectId, id, versionId: row.v.id, folderId: row.f.folderId, name: row.f.name, mime: row.v.mime, storageKey: row.v.storageKey };
}

/** Delegation is rechecked before accepting bytes and again under the canonical file tree lock. */
export async function uploadGrant(token: string, pass: string | undefined, folder: string | undefined, q: Q = db) {
  const r = await materialGrant(token, pass, 'upload', q);
  const folderId = folder ?? r.link.targetId;
  if (!materialScopeOf(r.link).view && folderId !== r.link.targetId) throw notFound();
  await folderPath(q, r, folderId);
  const [actor] = r.link.createdBy ? await q.select().from(s.user).where(eq(s.user.id, r.link.createdBy)) : [];
  if (!actor) throw notFound();
  const ctx = await requestContext.run({ ...currentRequest(), method: 'POST', path: `/api/projects/${r.link.projectId}/files` }, () => requireProject(actor, r.link.projectId, 'member', q)).catch(error=>{if(error instanceof AppError)throw notFound();throw error;});
  const area = (await q.select({ areaId: s.folder.areaId }).from(s.folder).where(and(eq(s.folder.id, folderId), eq(s.folder.projectId, r.link.projectId))))[0]?.areaId ?? null;
  if (ctx.role === 'guest' || ctx.access.preview || stageOf(ctx.access) !== 'edit' || !seesTool(ctx.access, 'files') || !ctx.access.sees(area)) throw notFound();
  return { ...r, folderId, ctx: { actor, workspaceId: r.link.workspaceId, projectId: r.link.projectId, access: ctx.access } };
}

export async function materialUpload(token: string, pass: string | undefined, folder: string | undefined, input: { opId: string; name: string; mime: string; upload: storage.Upload }) {
  try {
    const r = await uploadGrant(token, pass, folder);
    await upload(r.ctx, { ...input, folderId: r.folderId, same: 'new', external: { linkId: r.link.id, authorize: async tx => {
      await tx.select({ id: s.shareLink.id }).from(s.shareLink).where(eq(s.shareLink.id, r.link.id)).for('update');
      await tx.select({ id: s.project.id }).from(s.project).where(eq(s.project.id, r.link.projectId)).for('share');
      await uploadGrant(token, pass, folder, tx);
    } } });
    await record(r.link.id, 'upload');
    return { received: true as const };
  } catch (error) { await storage.discard(input.upload.tmpPath); throw error; }
}

/** ZIP paths start at the shared root, never at project or area ancestors. */
export async function materialZip(token: string, pass: string | undefined) {
  const r = await materialGrant(token, pass, 'download');
  if (r.link.kind !== 'folder') throw notFound();
  const access = await publicAccess(db, r.link.projectId, null);
  const folders = await db.select().from(s.folder).where(and(eq(s.folder.projectId, r.link.projectId), areaCondition(access, s.folder.areaId)));
  const ids = new Set([r.link.targetId]);
  for (let grew = true; grew;) { grew = false; for (const f of folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; } }
  const rows = await versionRows(db).where(and(eq(s.file.projectId, r.link.projectId), inArray(s.file.folderId, [...ids]), isNull(s.file.deletedAt))).limit(1001);
  if (rows.length > 1000 || rows.reduce((n, r) => n + Number(r.v.size), 0) > 200 * 1024 * 1024) throw unprocessable('Der Ordner ist zu groß für ein ZIP (höchstens 1000 Dateien und 200 MB).');
  const safe = (name: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+$/, '_') || '_';
  const archive: Zippable = {}, used = new Set<string>();
  let bytes = 0;
  for (const row of rows) {
    const current = await materialFile(token, pass, row.f.id, true, false);
    const path = await folderPath(db, r, current.folderId!);
    let name = [...path.map(p => safe(p.name)), safe(current.name)].join('/');
    const base = name; for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    used.add(name.toLowerCase());
    bytes += await storage.fileSize(current.storageKey);
    if (bytes > 200 * 1024 * 1024) throw unprocessable('Der Ordner ist zu groß für ein ZIP (höchstens 1000 Dateien und 200 MB).');
    const { stream } = await storage.open(current.storageKey);
    archive[name] = [new Uint8Array(await new Response(stream).arrayBuffer()), { level: 0 }];
  }
  await record(r.link.id, 'download');
  return { zip: zipSync(archive), name: safe(r.target.title) + '.zip' };
}
