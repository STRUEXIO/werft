import { readFile } from 'node:fs/promises';
import { TEXT_FILE_MAX_BYTES, textFileFormat } from '@werft/contracts';
import { decodeSearchText } from './searchText.js';
import { signal } from '../automations/signal.js';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FileDto, FileUploadResultDto, FolderDto } from '@werft/contracts';
import { notFound, sameName, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { cleanName } from '../attachments/service.js';
import { assertArea } from '../areas/service.js';
import { touchActivity } from '../projects/repository.js';
import * as taskRepo from '../tasks/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { ctxSees, emitAccessChanged, retagEvents } from '../access/service.js';
import * as repo from './repository.js';
import { afterUpload } from './preview.js';
import type { RemoteRef } from './schema.js';

const { folder, file, fileVersion, fileLink } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/**
 * Project filing (package P11) `runOperation` with event; files are stored in the file storage
 * `<workspace>/<fassungs-id>` And before the line is placed (visible means: present).
 */

/** Area of a folder (P15; without folder = General) – guided by trigger on all levels */
export async function folderArea(tx: Tx, folderId: string | null): Promise<string | null> {
  if (!folderId) return null;
  const [r] = await tx.select({ areaId: folder.areaId }).from(folder).where(eq(folder.id, folderId));
  return r?.areaId ?? null;
}

export async function emitFile(tx: Tx, ctx: ProjectCtx, opId: string | null, dto: FileDto, meta?: Record<string, unknown> | null, external = false) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'file.changed', actorId: external ? null : ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: meta ?? null, area: await folderArea(tx, dto.folderId) });
  await touchActivity(tx, ctx.projectId);
}

export async function emitFolder(tx: Tx, ctx: ProjectCtx, opId: string, dto: FolderDto) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'folder.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: dto.areaId });
}

const safeMime = (m: string) => (/^[\w.+-]+\/[\w.+-]+$/.test(m) ? m.toLowerCase() : 'application/octet-stream');

/** Target folder (or top level = General) – must be visible to the person (P15) */
async function requireFolder(tx: Tx, ctx: ProjectCtx, folderId: string | null | undefined) {
  const f = folderId ? await repo.getFolder(tx, ctx.projectId, folderId) : null;
  if ((folderId && !f) || !ctxSees(ctx, f?.areaId ?? null)) throw unprocessable('Diesen Ordner gibt es in diesem Projekt nicht.', { folderId: ['unbekannt'] });
  return f;
}

/** Simultaneous uploads with the same name in the same folder one after the other (otherwise two files would be created) */
async function lockName(tx: Tx, projectId: string, folderId: string | null, name: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${projectId}/${folderId ?? '-'}/${name.toLowerCase()}`}))`);
}

/**
 * Upload to a folder `fileId` If there is already a file in the folder with this name, then it will be decided
 * `same` (Briefing AF21 – same name alone is not an order to replace): `version` = new version of it (remain
 * old), `new` = own file “Name (2)”, without indication 409 `same_name` with the existing file.
 */
export async function upload(ctx: ProjectCtx, input: { opId: string; folderId: string | null; fileId?: string; expectedVersion?: number; same?: 'version' | 'new'; name: string; mime: string; upload: files.Upload; external?: { linkId: string; authorize: (tx: Tx) => Promise<void> }; /** ADR 0306 */ linkUrl?: string; /** ADR 0363 */ remote?: RemoteRef; shortcutId?: string }) {
  let name = cleanName(input.name);
  const mime = safeMime(input.mime);
  const candidate = !input.remote && !input.linkUrl && input.upload.size <= TEXT_FILE_MAX_BYTES;
  const versionId = randomUUID();
  const storageKey = `${ctx.workspaceId}/${versionId}`;
  let stored = false;
  let body: string | null | undefined;
  try {
    const r = await runOperation<FileUploadResultDto>(
      {
        scope: ctx.workspaceId,
        actorId: ctx.actor.id,
        opId: input.opId,
        kind: input.external ? 'file.share-upload' : 'file.upload',
        request: { ...(input.external ? { shareId: input.external.linkId } : {}), ...(input.linkUrl ? { linkUrl: input.linkUrl } : {}), ...(input.remote ? { remote: { serviceId: input.remote.serviceId, item: input.remote.item, ...(input.shortcutId ? { root: input.remote.root, providerFile: input.remote.fileId, account: input.remote.accountId } : {}) } } : {}), folderId: input.folderId, fileId: input.fileId ?? null, ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }), same: input.same ?? null, name, mime, size: input.upload.size, sha256: input.upload.sha256 },
      },
      201,
      async (tx) => {
        await repo.lockTree(tx, ctx.projectId);
        if (input.external) await input.external.authorize(tx);
        let target: typeof file.$inferSelect | null;
        if (input.fileId) {
          target = await repo.getFile(tx, ctx.projectId, input.fileId, true);
          if (!target || target.deletedAt) throw notFound('Diese Datei gibt es nicht mehr.');
          if (input.expectedVersion !== undefined && target.version !== input.expectedVersion) throw versionConflict(await repo.fileDto(tx, ctx.projectId, target.id));
        } else {
          await requireFolder(tx, ctx, input.folderId);
          await lockName(tx, ctx.projectId, input.folderId, name);
          const same = await repo.sameName(tx, ctx.projectId, input.folderId, name);
          if (same && !input.same) throw sameName(await repo.fileDto(tx, ctx.projectId, same.id));
          if (same && input.same === 'new') {
            const base = name;
            for (let i = 2; await repo.sameName(tx, ctx.projectId, input.folderId, name); i++) name = withSuffix(base, i);
            target = null;
          } else target = same ? await repo.getFile(tx, ctx.projectId, same.id, true) : null;
        }
        // ADR 0306: a link stays a link – its address changes only through „change address“, never by an upload
        if (target && !input.linkUrl && target.currentVersionId) {
          const [cur] = await tx.select({ linkUrl: fileVersion.linkUrl }).from(fileVersion).where(eq(fileVersion.id, target.currentVersionId));
          if (cur?.linkUrl) throw unprocessable('Ein Link bekommt keine hochgeladene Fassung – ändere seine Adresse.');
        }
        if (!stored) {
          if (candidate && textFileFormat(target?.name ?? name, mime)) {
            body = decodeSearchText(await readFile(input.upload.tmpPath));
          }
          await files.commit(input.upload.tmpPath, storageKey);
          stored = true;
        }
        const newVersion = !!target;
        let fileId: string;
        let number = 1;
        if (target) {
          fileId = target.id;
          const [m] = await tx.select({ n: sql<number>`coalesce(max(${fileVersion.number}), 0)::int` }).from(fileVersion).where(eq(fileVersion.fileId, fileId));
          number = Number(m?.n ?? 0) + 1;
        } else {
          const [row] = await tx
            .insert(file)
            .values({ id: input.shortcutId, workspaceId: ctx.workspaceId, projectId: ctx.projectId, folderId: input.folderId, name, createdBy: input.external ? null : ctx.actor.id })
            .returning();
          fileId = row!.id;
        }
        await tx
          .insert(fileVersion)
          .values({ id: versionId, projectId: ctx.projectId, fileId, number, mime, size: input.upload.size, sha256: input.upload.sha256, storageKey, uploaderId: input.external ? null : ctx.actor.id, linkUrl: input.linkUrl ?? null, remote: input.remote ?? null });
        if (body !== undefined) {
          await tx.execute(sql`insert into file_search_text (version_id, body) values (${versionId}, ${body})`);
        }
        await tx
          .update(file)
          .set({ currentVersionId: versionId, updatedAt: new Date(), version: target ? target.version + 1 : 1 })
          .where(eq(file.id, fileId));
        const dto = (await repo.fileDto(tx, ctx.projectId, fileId))!;
        await emitFile(tx, ctx, input.opId, dto, { action: newVersion ? 'file-version' : 'file-added', name: dto.name, excerpt: input.external ? 'Über Freigabelink hochgeladen' : newVersion ? `Fassung ${number}` : undefined }, !!input.external);
        // ADR 0066: new version (A05) – tied to exactly this version
        await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'file.version', target: { kind: 'file', id: fileId }, key: versionId, actorId: input.external ? null : ctx.actor.id });
        return { file: dto, newVersion };
      },
    );
    if (r.replayed) await files.discard(input.upload.tmpPath);
    // ADR 0130: Prepare Office Preview immediately (outside of the transaction, own queue)
    if (!r.replayed) await afterUpload(ctx.projectId, versionId, input.name).catch(() => {});
    return r;
  } catch (err) {
    if (stored) await files.remove(storageKey);
    else await files.discard(input.upload.tmpPath);
    throw err;
  }
}

/** Make older version back to current – no copy, the version list remains complete */
export async function restoreVersion(ctx: ProjectCtx, fileId: string, versionId: string, opId: string) {
  return runOperation<FileDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.version.restore', request: { fileId, versionId } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFile(tx, ctx.projectId, fileId, true);
    if (!row || row.deletedAt) throw notFound('Diese Datei gibt es nicht mehr.');
    const [v] = await tx.select().from(fileVersion).where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.id, versionId)));
    if (!v) throw notFound('Diese Fassung gibt es nicht.');
    await tx.update(file).set({ currentVersionId: v.id, version: row.version + 1, updatedAt: new Date() }).where(eq(file.id, fileId));
    const dto = (await repo.fileDto(tx, ctx.projectId, fileId))!;
    await emitFile(tx, ctx, opId, dto, { action: 'file-version', name: dto.name, excerpt: `Fassung ${v.number} wiederhergestellt` });
    return dto;
  });
}

/** Rename and move (with version check); in the target it must not already be named */
export async function update(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; folderId?: string | null } }) {
  const { opId, ...request } = input;
  return runOperation<FileDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.update', request: { id, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFile(tx, ctx.projectId, id, true);
    if (!row || row.deletedAt) throw notFound('Diese Datei gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await repo.fileDto(tx, ctx.projectId, id));
    const name = input.patch.name !== undefined ? cleanName(input.patch.name) : row.name;
    const folderId = input.patch.folderId !== undefined ? input.patch.folderId : row.folderId;
    await requireFolder(tx, ctx, folderId);
    await lockName(tx, ctx.projectId, folderId, name);
    if (await repo.sameName(tx, ctx.projectId, folderId, name, id)) throw unprocessable(`Dort gibt es schon eine Datei „${name}“.`, { name: ['vorhanden'] });
    await tx.update(file).set({ name, folderId, version: row.version + 1, updatedAt: new Date() }).where(eq(file.id, id));
    const dto = (await repo.fileDto(tx, ctx.projectId, id))!;
    const newArea = await folderArea(tx, folderId);
    if ((await folderArea(tx, row.folderId)) !== newArea) {
      await retagEvents(tx, ctx.projectId, [id], newArea, true);
      await emitAccessChanged(tx, ctx, opId);
    }
    await emitFile(tx, ctx, opId, dto);
    return dto;
  });
}

/** Choose a folder in the selected area; optional folder creation and movement commit together. */
export async function moveFileArea(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; sourceAreaId: string | null; areaId: string | null; folderId: string | null; createFolder?: { name: string } }) {
  const { opId, ...request } = input;
  return runOperation<FileDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.area-move', request: { id, ...request } }, 200, async tx => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFile(tx, ctx.projectId, id, true);
    if (!row || row.deletedAt || !ctxSees(ctx, await folderArea(tx, row.folderId))) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(await repo.fileDto(tx, ctx.projectId, id));
    if (await folderArea(tx, row.folderId) !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (input.createFolder) {
      if (!input.folderId || await repo.getFolder(tx, ctx.projectId, input.folderId)) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
      // Serialise empty-area drops and require a fresh selection if another folder appeared.
      const existing = await repo.folders(tx, ctx.projectId);
      if (existing.some(f => f.areaId === areaId)) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
      const [created] = await tx.insert(folder).values({ id: input.folderId, workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId: null, areaId, name: input.createFolder.name, createdBy: ctx.actor.id }).returning();
      await emitFolder(tx, ctx, opId, repo.toFolderDto(created!));
    }
    const target = await requireFolder(tx, ctx, input.folderId);
    if ((target?.areaId ?? null) !== areaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    await lockName(tx, ctx.projectId, input.folderId, row.name);
    if (await repo.sameName(tx, ctx.projectId, input.folderId, row.name, id)) throw unprocessable(`Dort gibt es schon eine Datei „${row.name}“.`, { name: ['vorhanden'] });
    await tx.update(file).set({ folderId: input.folderId, version: row.version + 1, updatedAt: new Date() }).where(eq(file.id, id));
    if (await folderArea(tx, row.folderId) !== areaId) {
      await retagEvents(tx, ctx.projectId, [id], areaId, true);
      await emitAccessChanged(tx, ctx, opId);
    }
    const dto = (await repo.fileDto(tx, ctx.projectId, id))!;
    await emitFile(tx, ctx, opId, dto);
    return dto;
  });
}

/** When you bring back, an entry of the same name does not give way – the name gets an addition. */
export async function trash(ctx: ProjectCtx, id: string, opId: string, restore = false) {
  return runOperation<FileDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: restore ? 'file.restore' : 'file.trash', request: { id } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFile(tx, ctx.projectId, id, true);
    if (!row) throw notFound('Diese Datei gibt es nicht mehr.');
    let name = row.name;
    let folderId = row.folderId;
    if (restore && row.deletedAt) {
      // Folders now closed? Then to the top level
      if (folderId && !(await repo.getFolder(tx, ctx.projectId, folderId))) folderId = null;
      await lockName(tx, ctx.projectId, folderId, name);
      for (let i = 2; await repo.sameName(tx, ctx.projectId, folderId, name, id); i++) name = withSuffix(row.name, i);
    }
    const [u] = await tx
      .update(file)
      .set({ deletedAt: restore ? null : (row.deletedAt ?? new Date()), name, folderId, version: row.version + 1, updatedAt: new Date() })
      .where(eq(file.id, id))
      .returning();
    const dto = (await repo.fileDtos(tx, [u!]))[0]!;
    await emitFile(tx, ctx, opId, dto, restore ? null : { action: 'file-deleted', name: dto.name });
    return dto;
  });
}

/** ‘Report.pdf’ → ‘Report (2).pdf’ */
function withSuffix(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/**
 * ADR 0220: Attachments of a mail response to the shelf – folder “Per mail” at the top level in the area of the
 * content (created as needed). Files are already stored; same names get “(2)”.
 */
export async function insertMailFiles(tx: Tx, ctx: ProjectCtx, opId: string, areaId: string | null, items: { versionId: string; name: string; mime: string; size: number; sha256: string; storageKey: string }[]): Promise<{ id: string; name: string }[]> {
  if (!items.length) return [];
  const FOLDER = 'Per Mail';
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${ctx.projectId}/mail-folder/${areaId ?? '-'}`}))`);
  let [f] = await tx.select().from(folder).where(and(eq(folder.projectId, ctx.projectId), sql`${folder.parentId} is null`, areaId ? eq(folder.areaId, areaId) : sql`${folder.areaId} is null`, eq(folder.name, FOLDER)));
  if (!f) {
    [f] = await tx.insert(folder).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId: null, areaId, name: FOLDER, createdBy: ctx.actor.id }).returning();
    await emitFolder(tx, ctx, opId, repo.toFolderDto(f!));
  }
  const out: { id: string; name: string }[] = [];
  for (const it of items) {
    let name = cleanName(it.name);
    await lockName(tx, ctx.projectId, f!.id, name);
    for (let i = 2; await repo.sameName(tx, ctx.projectId, f!.id, name); i++) name = withSuffix(cleanName(it.name), i);
    const [row] = await tx.insert(file).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, folderId: f!.id, name, createdBy: ctx.actor.id }).returning();
    await tx.insert(fileVersion).values({ id: it.versionId, projectId: ctx.projectId, fileId: row!.id, number: 1, mime: safeMime(it.mime), size: it.size, sha256: it.sha256, storageKey: it.storageKey, uploaderId: ctx.actor.id });
    await tx.update(file).set({ currentVersionId: it.versionId, version: 1 }).where(eq(file.id, row!.id));
    const dto = (await repo.fileDto(tx, ctx.projectId, row!.id))!;
    await emitFile(tx, ctx, opId, dto, { action: 'file-added', name: dto.name });
    out.push({ id: row!.id, name });
  }
  return out;
}

/** ADR 0339: a file generated by Werft (inspection PDF) in a given folder – inside the caller's operation */
export async function insertGeneratedFile(tx: Tx, ctx: ProjectCtx, opId: string, folderId: string | null, it: { versionId: string; name: string; mime: string; size: number; sha256: string; storageKey: string }, meta: Record<string, unknown>): Promise<FileDto> {
  await requireFolder(tx, ctx, folderId);
  const base = cleanName(it.name);
  let name = base;
  await lockName(tx, ctx.projectId, folderId, name);
  for (let i = 2; await repo.sameName(tx, ctx.projectId, folderId, name); i++) name = withSuffix(base, i);
  const [row] = await tx.insert(file).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, folderId, name, createdBy: ctx.actor.id }).returning();
  await tx.insert(fileVersion).values({ id: it.versionId, projectId: ctx.projectId, fileId: row!.id, number: 1, mime: safeMime(it.mime), size: it.size, sha256: it.sha256, storageKey: it.storageKey, uploaderId: ctx.actor.id });
  await tx.update(file).set({ currentVersionId: it.versionId, version: 1 }).where(eq(file.id, row!.id));
  const dto = (await repo.fileDto(tx, ctx.projectId, row!.id))!;
  await emitFile(tx, ctx, opId, dto, { action: 'file-added', name: dto.name, ...meta });
  return dto;
}

/** ADR 0339: the folder exists in the project and the person sees it (area) */
export async function checkFolder(tx: Tx, ctx: ProjectCtx, folderId: string | null) {
  return requireFolder(tx, ctx, folderId);
}

/* ---------- Folders ---------- */

export async function createFolder(ctx: ProjectCtx, input: { opId: string; name: string; parentId?: string | null; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<FolderDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'folder.create', request }, 201, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    if (input.parentId) await requireFolder(tx, ctx, input.parentId);
    // Top level area only; subfolders belong to the area of their folder
    const areaId = input.parentId ? null : await assertArea(tx, ctx, input.areaId);
    const [row] = await tx
      .insert(folder)
      .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, parentId: input.parentId ?? null, areaId, name: input.name, createdBy: ctx.actor.id })
      .returning();
    const dto = repo.toFolderDto(row!);
    await emitFolder(tx, ctx, opId, dto);
    return dto;
  });
}

/** Assign top level folders to a range (P14; zero = General) */
export async function assignFolderArea(ctx: ProjectCtx, id: string, input: { opId: string; areaId: string | null; expectedVersion?: number; sourceAreaId?: string | null; moveRoot?: boolean; parentId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<FolderDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'folder.area', request: { id, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFolder(tx, ctx.projectId, id, true);
    if (!row) throw notFound('Diesen Ordner gibt es nicht mehr.');
    if (row.parentId && !input.moveRoot) throw unprocessable('Nur Ordner der obersten Ebene gehören zu einem Bereich.');
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (!ctxSees(ctx, row.areaId)) throw notFound();
    if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) throw versionConflict(repo.toFolderDto(row));
    if (input.sourceAreaId !== undefined && row.areaId !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const parentId = input.moveRoot ? input.parentId ?? null : row.parentId;
    if (parentId) {
      const parent = await repo.getFolder(tx, ctx.projectId, parentId);
      if (!parent || parent.areaId !== areaId || !ctxSees(ctx, parent.areaId)) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
      const all = await repo.folders(tx, ctx.projectId);
      for (let p: string | null = parentId; p; p = all.find(f => f.id === p)?.parentId ?? null) if (p === id) throw unprocessable('Ein Ordner kann nicht in sich selbst liegen.');
    }

    const [u] = await tx.update(folder).set({ areaId, parentId, version: row.version + 1 }).where(eq(folder.id, id)).returning();
    const dto = repo.toFolderDto(u!);
    await emitFolder(tx, ctx, opId, dto);
    if (row.areaId !== areaId) await movedTree(tx, ctx, opId, id, areaId);
    return dto;
  });
}

/** Folders (with subfolders and files) in another area: Take history, reload clients */
export async function movedTree(tx: Tx, ctx: ProjectCtx, opId: string, rootId: string, areaId: string | null) {
  const all = await tx.select({ id: folder.id, parentId: folder.parentId }).from(folder).where(eq(folder.projectId, ctx.projectId));
  const ids = [rootId];
  for (let i = 0; i < ids.length; i++) for (const f of all) if (f.parentId === ids[i]) ids.push(f.id);
  const inside = await tx.select({ id: file.id }).from(file).where(and(eq(file.projectId, ctx.projectId), inArray(file.folderId, ids)));
  await retagEvents(tx, ctx.projectId, [...ids, ...inside.map((f) => f.id)], areaId, true);
  await emitAccessChanged(tx, ctx, opId);
}

/** Area resolved: folder one level up (in the area operation) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(folder).set({ areaId: to, version: sql`${folder.version} + 1` }).where(and(eq(folder.projectId, projectId), eq(folder.areaId, from)));
}

/** Rename and move; a folder cannot be in itself or one of its subfolders */
export async function updateFolder(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; parentId?: string | null } }) {
  const { opId, ...request } = input;
  return runOperation<FolderDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'folder.update', request: { id, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFolder(tx, ctx.projectId, id, true);
    if (!row) throw notFound('Diesen Ordner gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toFolderDto(row));
    const parentId = input.patch.parentId !== undefined ? input.patch.parentId : row.parentId;
    if (parentId) {
      const all = await repo.folders(tx, ctx.projectId);
      const byId = new Map(all.map((f) => [f.id, f]));
      if (!byId.has(parentId) || !ctxSees(ctx, byId.get(parentId)!.areaId)) throw unprocessable('Diesen Ordner gibt es in diesem Projekt nicht.');
      for (let p: string | null = parentId; p; p = byId.get(p)?.parentId ?? null) {
        if (p === id) throw unprocessable('Ein Ordner kann nicht in sich selbst liegen.');
      }
    }
    const [u] = await tx
      .update(folder)
      .set({ name: input.patch.name ?? row.name, parentId, version: row.version + 1 })
      .where(eq(folder.id, id))
      .returning();
    const dto = repo.toFolderDto(u!);
    await emitFolder(tx, ctx, opId, dto);
    if (row.areaId !== u!.areaId) await movedTree(tx, ctx, opId, id, u!.areaId);
    return dto;
  });
}

/**
 * Resolve folders (return, nothing is deleted): Subfolders and files move up one level; files of the same name
 * get an addition there. An event for the folder, clients reload the shelf.
 */
export async function dissolveFolder(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ moved: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'folder.dissolve', request: { id } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFolder(tx, ctx.projectId, id, true);
    if (!row) throw notFound('Diesen Ordner gibt es nicht mehr.');
    // Subfolders move up; at top level they keep the area of the resolved folder (P14)
    await tx
      .update(folder)
      .set({ parentId: row.parentId, ...(row.parentId ? {} : { areaId: row.areaId }), version: sql`${folder.version} + 1` })
      .where(and(eq(folder.projectId, ctx.projectId), eq(folder.parentId, id)));
    const inside = await tx.select().from(file).where(and(eq(file.projectId, ctx.projectId), eq(file.folderId, id))).for('update');
    for (const f of inside) {
      let name = f.name;
      if (!f.deletedAt) for (let i = 2; await repo.sameName(tx, ctx.projectId, row.parentId, name, f.id); i++) name = withSuffix(f.name, i);
      await tx.update(file).set({ folderId: row.parentId, name, version: f.version + 1 }).where(eq(file.id, f.id));
    }
    await tx.delete(folder).where(eq(folder.id, id));
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: 'folder.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: id,
      payload: { id, parentId: row.parentId },
      area: row.areaId,
    });
    return { moved: inside.length };
  });
}

/* ---------- Linking to tasks ---------- */

export async function setLink(ctx: ProjectCtx, fileId: string, input: { opId: string; taskId: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<FileDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'file.link', request: { fileId, ...request } }, 200, async (tx) => {
    await repo.lockTree(tx, ctx.projectId);
    const row = await repo.getFile(tx, ctx.projectId, fileId, true);
    if (!row || row.deletedAt) throw notFound('Diese Datei gibt es nicht mehr.');
    const t = await taskRepo.getTaskRow(tx, ctx.projectId, input.taskId);
    if (!t || !ctxSees(ctx, t.areaId)) throw unprocessable('Diese Aufgabe gibt es in diesem Projekt nicht.', { taskId: ['unbekannt'] });
    if (input.on) await tx.insert(fileLink).values({ projectId: ctx.projectId, fileId, taskId: input.taskId }).onConflictDoNothing();
    else await tx.delete(fileLink).where(and(eq(fileLink.fileId, fileId), eq(fileLink.taskId, input.taskId)));
    const dto = (await repo.fileDto(tx, ctx.projectId, fileId))!;
    await emitFile(tx, ctx, opId, dto);
    return dto;
  });
}

/* ---------- Download and clean up ---------- */

export async function forDownload(projectId: string, fileId: string, versionId?: string) {
  const row = await repo.getFile(db, projectId, fileId);
  if (!row) return null;
  const [v] = await db
    .select()
    .from(fileVersion)
    .where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.id, versionId ?? row.currentVersionId ?? '00000000-0000-0000-0000-000000000000')));
  return v ? { name: row.name, mime: v.mime, storageKey: v.storageKey, deleted: !!row.deletedAt, remote: v.remote ?? null } : null;
}

/** files longer than `days` Days in the trash, finally remove – all versions */
export async function purgeTrash(days: number, batch = 100): Promise<number> {
  const rows = await db
    .select({ id: file.id, workspaceId: file.workspaceId, projectId: file.projectId, folderId: file.folderId })
    .from(file)
    .where(sql`${file.deletedAt} < now() - make_interval(days => ${days})`)
    .limit(batch);
  for (const r of rows) {
    const vs = await db.select({ storageKey: fileVersion.storageKey, preview: schema.filePreview.storageKey }).from(fileVersion).leftJoin(schema.filePreview, eq(schema.filePreview.versionId, fileVersion.id)).where(eq(fileVersion.fileId, r.id));
    for (const v of vs) {
      await files.remove(v.storageKey);
      if (v.preview) await files.remove(v.preview);
    }
    await db.transaction(async (tx) => {
      await repo.lockTree(tx, r.projectId);
      await tx.delete(file).where(eq(file.id, r.id));
      await emitEvent(tx, { scope: scopeOf(r.projectId), workspaceId: r.workspaceId, type: 'file.removed', actorId: null, opId: null, entityId: r.id, payload: { id: r.id, folderId: r.folderId }, area: await folderArea(tx, r.folderId) });
    });
  }
  return rows.length;
}
