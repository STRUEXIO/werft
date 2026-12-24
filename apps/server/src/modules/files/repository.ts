import { INLINE_IMAGE_TYPES } from '@werft/domain';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DriveKind, FileDto, FileVersionDto, FolderDto, RemoteFileDto, TaskAttachmentEntryDto } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { areaCondition, taskCondition, type Access } from '../access/service.js';
import type { RemoteRef } from './schema.js';

type Q = Tx | typeof db;
const { folder, file, fileVersion, fileLink, attachment, task } = schema;

export const toFolderDto = (r: typeof folder.$inferSelect): FolderDto => ({ id: r.id, parentId: r.parentId, name: r.name, areaId: r.areaId, version: r.version });

/** Zugriffsbereich (P15): Bereich einer Datei = Bereich ihres Ordners (ohne Ordner = Allgemein) */
const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
const fileVisible = (access?: Access) => (access ? areaCondition(access, fileArea) : undefined);

export async function folders(q: Q, projectId: string, access?: Access): Promise<FolderDto[]> {
  const rows = await q
    .select()
    .from(folder)
    .where(and(eq(folder.projectId, projectId), access ? areaCondition(access, folder.areaId) : undefined))
    .orderBy(sql`${folder.name} collate "werft_natural"`, asc(folder.id));
  return rows.map(toFolderDto);
}

export async function getFolder(q: Q, projectId: string, id: string, forUpdate = false) {
  const query = q.select().from(folder).where(and(eq(folder.projectId, projectId), eq(folder.id, id)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

export async function getFile(q: Q, projectId: string, id: string, forUpdate = false) {
  const query = q.select().from(file).where(and(eq(file.projectId, projectId), eq(file.id, id)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/** Dateizeilen → DTOs mit Angaben der aktuellen Fassung, Fassungszahl und verknüpften Aufgaben (ohne N+1) */
export async function fileDtos(q: Q, rows: (typeof file.$inferSelect)[], access?: Access, viewer?: string): Promise<FileDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  // W08: offene Rückmeldungen, Abnahmestand, persönlicher Lesestand
  const open = await q
    .select({ fileId: schema.fileComment.fileId, n: sql<number>`count(*)::int` })
    .from(schema.fileComment)
    .where(and(inArray(schema.fileComment.fileId, ids), isNull(schema.fileComment.parentId), eq(schema.fileComment.state, 'open'), isNull(schema.fileComment.deletedAt)))
    .groupBy(schema.fileComment.fileId);
  const approvals = await q
    .selectDistinctOn([schema.approval.targetId], { targetId: schema.approval.targetId, state: schema.approval.state, versionNumber: schema.approval.versionNumber })
    .from(schema.approval)
    .where(and(eq(schema.approval.targetKind, 'file'), inArray(schema.approval.targetId, ids), sql`${schema.approval.state} <> 'withdrawn'`))
    .orderBy(schema.approval.targetId, desc(schema.approval.createdAt));
  const seen = viewer ? await q.select({ fileId: schema.fileSeen.fileId, at: schema.fileSeen.seenAt }).from(schema.fileSeen).where(and(eq(schema.fileSeen.userId, viewer), inArray(schema.fileSeen.fileId, ids))) : [];
  const foreignComments = viewer
    ? await q
        .select({ fileId: schema.fileComment.fileId, last: sql<string>`max(${schema.fileComment.createdAt})` })
        .from(schema.fileComment)
        .where(and(inArray(schema.fileComment.fileId, ids), isNull(schema.fileComment.deletedAt), sql`${schema.fileComment.authorId} is distinct from ${viewer}`))
        .groupBy(schema.fileComment.fileId)
    : [];
  const versions = await q
    .select({ id: fileVersion.id, fileId: fileVersion.fileId, number: fileVersion.number, mime: fileVersion.mime, size: fileVersion.size, uploaderId: fileVersion.uploaderId, createdAt: fileVersion.createdAt, linkUrl: fileVersion.linkUrl, linkCheck: fileVersion.linkCheck, remote: fileVersion.remote })
    .from(fileVersion)
    .where(inArray(fileVersion.fileId, ids));
  // ADR 0363: name and kind of the storage services of linked external files
  const serviceIds = [...new Set(versions.map((v) => v.remote?.serviceId).filter((x): x is string => !!x))];
  const services = serviceIds.length ? await q.select({ id: schema.driveService.id, name: schema.driveService.name, kind: schema.driveService.kind }).from(schema.driveService).where(inArray(schema.driveService.id, serviceIds)) : [];
  // verknüpfte Aufgaben nur, soweit sichtbar (P15)
  const tags = await tagIdsOf(q, ids);
  const links = await q
    .select({ fileId: fileLink.fileId, taskId: fileLink.taskId })
    .from(fileLink)
    .innerJoin(task, eq(task.id, fileLink.taskId))
    .where(and(inArray(fileLink.fileId, ids), access ? taskCondition(access) : undefined));
  return rows.map((r) => {
    const mine = versions.filter((v) => v.fileId === r.id);
    const cur = mine.find((v) => v.id === r.currentVersionId) ?? mine.reduce((a, b) => (a && a.number > b.number ? a : b), mine[0]);
    return {
      id: r.id,
      projectId: r.projectId,
      folderId: r.folderId,
      name: r.name,
      mime: cur?.mime ?? 'application/octet-stream',
      size: cur?.size ?? 0,
      versionNumber: cur?.number ?? 1,
      versionCount: mine.length,
      uploaderId: cur?.uploaderId ?? null,
      updatedAt: r.updatedAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      versionAt: (cur?.createdAt ?? r.createdAt).toISOString(),
      deletedAt: r.deletedAt?.toISOString() ?? null,
      taskIds: links.filter((l) => l.fileId === r.id).map((l) => l.taskId),
      tagIds: tags.get(r.id) ?? [],
      version: r.version,
      openComments: open.find((o) => o.fileId === r.id)?.n ?? 0,
      approval: (() => {
        const a = approvals.find((x) => x.targetId === r.id);
        return a ? { state: a.state as 'pending' | 'approved' | 'changes', versionNumber: a.versionNumber } : null;
      })(),
      link: cur?.linkUrl ?? null,
      ...(cur?.linkUrl && !cur.remote ? { linkCheck: cur.linkCheck ?? null } : {}),
      ...(cur?.remote ? { remote: remoteDto(cur.remote, services), size: cur.remote.size ?? 0 } : {}),
      unread: viewer ? unreadFor(viewer, r, cur?.uploaderId ?? null, seen.find((x) => x.fileId === r.id)?.at ?? null, foreignComments.find((x) => x.fileId === r.id)?.last ?? null) : false,
    };
  });
}

/** ADR 0363: what a person sees of a linked external file (never the account or the path) */
function remoteDto(r: RemoteRef, services: { id: string; name: string; kind: DriveKind }[]): RemoteFileDto {
  const s = services.find((x) => x.id === r.serviceId);
  return { serviceId: r.serviceId, serviceName: s?.name ?? '', kind: s?.kind ?? 'webdav', mode: r.accountId ? 'service' : 'personal', mime: r.mime, size: r.size, modifiedAt: r.modifiedAt };
}

/** 0.152: Tags je Datei (Reihenfolge nach Namen) – die Datei ist sichtbar, also auch ihre Begriffe */
export async function tagIdsOf(q: Q, fileIds: string[]): Promise<Map<string, string[]>> {
  if (!fileIds.length) return new Map();
  const rows = await q
    .select({ fileId: schema.fileTagLink.fileId, tagId: schema.fileTagLink.tagId })
    .from(schema.fileTagLink)
    .innerJoin(schema.fileTag, eq(schema.fileTag.id, schema.fileTagLink.tagId))
    .where(inArray(schema.fileTagLink.fileId, fileIds))
    .orderBy(sql`${schema.fileTag.name} collate "werft_natural"`);
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.fileId, [...(out.get(r.fileId) ?? []), r.tagId]);
  return out;
}

export async function fileDto(q: Q, projectId: string, id: string, access?: Access, viewer?: string): Promise<FileDto | null> {
  const row = await getFile(q, projectId, id);
  return row ? ((await fileDtos(q, [row], access, viewer))[0] ?? null) : null;
}

/**
 * W08: „neu“ bezieht sich auf meinen Lesestand: seit meinem letzten Öffnen eine Fassung von jemand anderem oder eine
 * fremde Rückmeldung. Nie geöffnet: nur, wenn sie in den letzten 7 Tagen von jemand anderem kam (kein Dauer-„neu“).
 */
function unreadFor(viewer: string, r: typeof file.$inferSelect, uploader: string | null, seenAt: Date | null, lastForeign: string | null): boolean {
  const foreignVersion = uploader !== viewer;
  if (!seenAt) return foreignVersion && Date.now() - r.updatedAt.getTime() < 7 * 86_400_000;
  if (foreignVersion && r.updatedAt > seenAt) return true;
  return !!lastForeign && new Date(lastForeign) > seenAt;
}

export async function filesIn(q: Q, projectId: string, folderId: string | null, access?: Access, viewer?: string): Promise<FileDto[]> {
  const rows = await q
    .select()
    .from(file)
    .where(and(eq(file.projectId, projectId), folderId ? eq(file.folderId, folderId) : isNull(file.folderId), isNull(file.deletedAt), fileVisible(access)))
    .orderBy(sql`${file.name} collate "werft_natural"`, asc(file.id));
  return fileDtos(q, rows, access, viewer);
}

export async function trash(q: Q, projectId: string, access?: Access): Promise<FileDto[]> {
  const rows = await q
    .select()
    .from(file)
    .where(and(eq(file.projectId, projectId), isNotNull(file.deletedAt), fileVisible(access)))
    .orderBy(desc(file.deletedAt))
    .limit(500);
  return fileDtos(q, rows, access);
}

export async function counts(q: Q, projectId: string, access?: Access) {
  const [a] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(attachment)
    .innerJoin(task, eq(task.id, attachment.taskId))
    .where(and(eq(attachment.projectId, projectId), isNull(attachment.deletedAt), isNull(task.archivedAt), access ? taskCondition(access) : undefined));
  const [t] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(file)
    .where(and(eq(file.projectId, projectId), isNotNull(file.deletedAt), fileVisible(access)));
  return { attachmentCount: Number(a?.n ?? 0), trashCount: Number(t?.n ?? 0) };
}

/** Anhänge an (nicht gelöschten) Aufgaben – Sicht „An Aufgaben“ in der Ablage */
export async function taskAttachments(q: Q, projectId: string, access?: Access): Promise<TaskAttachmentEntryDto[]> {
  const rows = await q
    .select({ a: attachment, taskTitle: task.title })
    .from(attachment)
    .innerJoin(task, eq(task.id, attachment.taskId))
    .where(and(eq(attachment.projectId, projectId), isNull(attachment.deletedAt), isNull(task.archivedAt), access ? taskCondition(access) : undefined))
    .orderBy(desc(attachment.createdAt))
    .limit(500);
  return rows.map((r) => ({ id: r.a.id, taskId: r.a.taskId, taskTitle: r.taskTitle, name: r.a.name, mime: r.a.mime, size: r.a.size, createdAt: r.a.createdAt.toISOString() }));
}

export async function versions(q: Q, projectId: string, fileId: string, currentId: string | null): Promise<FileVersionDto[]> {
  const rows = await q
    .select()
    .from(fileVersion)
    .where(and(eq(fileVersion.projectId, projectId), eq(fileVersion.fileId, fileId)))
    .orderBy(desc(fileVersion.number));
  return rows.map((v) => ({ id: v.id, number: v.number, mime: v.mime, size: v.size, uploaderId: v.uploaderId, createdAt: v.createdAt.toISOString(), current: v.id === currentId, link: v.linkUrl ?? null }));
}

export async function filesOfTask(q: Q, projectId: string, taskId: string, access?: Access): Promise<FileDto[]> {
  const rows = await q
    .select({ f: file })
    .from(fileLink)
    .innerJoin(file, eq(file.id, fileLink.fileId))
    .where(and(eq(fileLink.projectId, projectId), eq(fileLink.taskId, taskId), isNull(file.deletedAt), fileVisible(access)))
    .orderBy(sql`lower(${file.name})`);
  return fileDtos(
    q,
    rows.map((r) => r.f),
    access,
  );
}

/** Aktive Datei gleichen Namens (ohne Groß/Klein) im selben Ordner */
export async function sameName(q: Q, projectId: string, folderId: string | null, name: string, exceptId?: string) {
  const [row] = await q
    .select()
    .from(file)
    .where(
      and(
        eq(file.projectId, projectId),
        folderId ? eq(file.folderId, folderId) : isNull(file.folderId),
        isNull(file.deletedAt),
        sql`lower(${file.name}) = lower(${name})`,
        exceptId ? sql`${file.id} <> ${exceptId}` : undefined,
      ),
    );
  return row ?? null;
}

/** W03: Bilder des Projekts für die Titelbild-Wahl – nur sichtbare, nicht im Papierkorb, aktuelle Fassung ein Bild */
export async function visibleImages(q: Q, projectId: string, access?: Access): Promise<FileDto[]> {
  const rows = await q
    .select({ f: file })
    .from(file)
    .innerJoin(fileVersion, eq(fileVersion.id, file.currentVersionId))
    .where(and(eq(file.projectId, projectId), isNull(file.deletedAt), inArray(fileVersion.mime, [...INLINE_IMAGE_TYPES]), fileVisible(access)))
    .orderBy(desc(file.updatedAt))
    .limit(200);
  return fileDtos(q, rows.map((r) => r.f), access);
}

/** W03: eine bestimmte Datei, sofern für diese Person sichtbar und nicht im Papierkorb */
export async function visibleFile(q: Q, projectId: string, id: string, access?: Access): Promise<FileDto | null> {
  const [row] = await q.select().from(file).where(and(eq(file.projectId, projectId), eq(file.id, id), isNull(file.deletedAt), fileVisible(access)));
  return row ? ((await fileDtos(q, [row], access))[0] ?? null) : null;
}

/** Serialize folder structure changes and material events in one project. */
export async function lockTree(tx: Tx, projectId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`folders/${projectId}`}))`);
}
