import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { protectedShortcuts } from './repository.js';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { mapArea } from '../areas/copy.js';
import { chunked, type CopyRun } from '../templates/types.js';

const { folder, file, fileVersion, fileLink, fileTag, fileTagLink } = schema;

/**
 * Folders (visible, tree) and files in their current version – older versions and trash not. Then the shortcuts
 * file ↔ task, provided both ends come along (Audit F02) – never a reference to the source project.
 */
export async function copyFiles(run: CopyRun) {
  if (!run.include.files) return;
  const folders = (await run.tx.select().from(folder).where(eq(folder.projectId, run.from))).filter((f) => run.access.sees(f.areaId));
  for (const f of folders) run.maps.folder.set(f.id, randomUUID());
  const done = new Set<string>();
  while (done.size < folders.length) {
    const next = folders.filter((f) => !done.has(f.id) && (!f.parentId || done.has(f.parentId) || !run.maps.folder.has(f.parentId)));
    if (!next.length) break;
    await run.tx.insert(folder).values(
      next.map((f) => ({
        id: run.maps.folder.get(f.id)!,
        workspaceId: run.workspaceId,
        projectId: run.to,
        parentId: f.parentId ? (run.maps.folder.get(f.parentId) ?? null) : null,
        name: f.name,
        areaId: f.parentId ? null : mapArea(run, f.areaId),
        createdBy: run.actorId,
      })),
    );
    next.forEach((f) => done.add(f.id));
  }
  const rows = await run.tx
    .select({ f: file, v: fileVersion })
    .from(file)
    .innerJoin(fileVersion, eq(fileVersion.id, file.currentVersionId))
    .where(and(eq(file.projectId, run.from), isNull(file.deletedAt)));
  const protect = await protectedShortcuts(run.tx, rows.map(r => r.v.remote));
  for (const { f, v } of rows) {
    // A project copy must not turn a protected reference into a plain provider URL.
    if (protect(v.remote)) continue;
    if (f.folderId ? !run.maps.folder.has(f.folderId) : !run.access.general) continue;
    const versionId = randomUUID();
    const key = `${run.workspaceId}/${versionId}`;
    if (!(await storage.copy(v.storageKey, key))) continue;
    run.stored.push(key);
    const [nf] = await run.tx
      .insert(file)
      .values({ workspaceId: run.workspaceId, projectId: run.to, folderId: f.folderId ? run.maps.folder.get(f.folderId)! : null, name: f.name, createdBy: run.actorId })
      .returning({ id: file.id });
    run.maps.file.set(f.id, nf!.id);
    await run.tx.insert(fileVersion).values({ id: versionId, projectId: run.to, fileId: nf!.id, number: 1, mime: v.mime, size: v.size, sha256: v.sha256, storageKey: key, uploaderId: run.actorId, linkUrl: v.linkUrl });
    await run.tx.update(file).set({ currentVersionId: versionId }).where(eq(file.id, nf!.id));
  }
  await copyFileLinks(run);
  await copyFileTags(run);
  await copyCovers(run);
}

/**
 * 0.152 (ADR 0154): Tags of copied files – always maintained terms, others only if they are attached to a
 * copied (i.e. visible) file.
 */
async function copyFileTags(run: CopyRun) {
  const tags = await run.tx.select().from(fileTag).where(eq(fileTag.projectId, run.from));
  if (!tags.length) return;
  const links: { fileId: string; tagId: string }[] = [];
  await chunked([...run.maps.file.keys()], 1000, async (part) => {
    links.push(...(await run.tx.select({ fileId: fileTagLink.fileId, tagId: fileTagLink.tagId }).from(fileTagLink).where(inArray(fileTagLink.fileId, part))));
  });
  const used = new Set(links.map((l) => l.tagId));
  const keep = tags.filter((x) => x.curated || used.has(x.id));
  const ids = new Map(keep.map((x) => [x.id, randomUUID()]));
  if (keep.length) await run.tx.insert(fileTag).values(keep.map((x) => ({ id: ids.get(x.id)!, workspaceId: run.workspaceId, projectId: run.to, name: x.name, color: x.color, curated: x.curated, createdBy: run.actorId })));
  const values = links.filter((l) => ids.has(l.tagId)).map((l) => ({ projectId: run.to, fileId: run.maps.file.get(l.fileId)!, tagId: ids.get(l.tagId)! }));
  await chunked(values, 1000, (part) => run.tx.insert(fileTagLink).values(part));
}

/** Linking between copied files and copied tasks */
async function copyFileLinks(run: CopyRun) {
  if (!run.maps.file.size || !run.maps.task.size) return;
  const rows: { fileId: string; taskId: string }[] = [];
  await chunked([...run.maps.file.keys()], 1000, async (part) => {
    rows.push(...(await run.tx.select({ fileId: fileLink.fileId, taskId: fileLink.taskId }).from(fileLink).where(and(eq(fileLink.projectId, run.from), inArray(fileLink.fileId, part)))));
  });
  const values = rows
    .filter((r) => run.maps.task.has(r.taskId))
    .map((r) => ({ projectId: run.to, fileId: run.maps.file.get(r.fileId)!, taskId: run.maps.task.get(r.taskId)! }));
  await chunked(values, 1000, (part) => run.tx.insert(fileLink).values(part));
}

/**
 * W03: Take title images in a controlled manner – only if the source file has been copied (own preview image
 * for the copy, reference to the copied file).
 */
async function copyCovers(run: CopyRun) {
  if (!run.maps.file.size || !run.maps.task.size) return;
  const rows = await run.tx.select({ id: schema.task.id, cover: schema.task.cover }).from(schema.task).where(and(eq(schema.task.projectId, run.from), isNotNull(schema.task.cover)));
  for (const r of rows) {
    const to = run.maps.task.get(r.id);
    const fileId = r.cover ? run.maps.file.get(r.cover.fileId) : undefined;
    if (!to || !fileId || !r.cover) continue;
    const key = `${run.workspaceId}/${randomUUID()}`;
    if (!(await storage.copy(r.cover.key, key))) continue;
    await run.tx.update(schema.task).set({ cover: { ...r.cover, fileId, key } }).where(eq(schema.task.id, to));
  }
}
