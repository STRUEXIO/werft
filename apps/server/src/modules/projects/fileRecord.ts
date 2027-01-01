import { and, asc, eq, isNull } from 'drizzle-orm';
import { unprocessable } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { areaCondition, taskCondition, type Access } from '../access/service.js';
import { recordLimit, recordZip } from './recordZip.js';

const { file, folder, fileVersion, fileTag, fileTagLink, fileLink, task, approval, approvalRun } = schema;

function byFile<T extends { fileId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.fileId);
    if (group) group.push(row);
    else groups.set(row.fileId, [row]);
  }
  return groups;
}

export async function fileRecord(projectId: string, access: Access, signal: AbortSignal) {
  const data = await db.transaction(async tx => {
    const folders = await tx.select().from(folder).where(and(eq(folder.projectId, projectId), areaCondition(access, folder.areaId)));
    const versions = await tx.select({ file, version: fileVersion }).from(file)
      .leftJoin(folder, eq(file.folderId, folder.id))
      .innerJoin(fileVersion, and(eq(fileVersion.fileId, file.id), eq(fileVersion.projectId, projectId)))
      .where(and(eq(file.projectId, projectId), isNull(file.deletedAt), areaCondition(access, folder.areaId)))
      .orderBy(asc(file.id), asc(fileVersion.number)).limit(60001);
    const tags = await tx.select({ fileId: fileTagLink.fileId, id: fileTag.id, name: fileTag.name }).from(fileTagLink)
      .innerJoin(fileTag, eq(fileTag.id, fileTagLink.tagId))
      .where(and(eq(fileTag.projectId, projectId), eq(fileTagLink.projectId, projectId)));
    const tasks = await tx.select({ fileId: fileLink.fileId, id: task.id, title: task.title, number: task.number }).from(fileLink)
      .innerJoin(task, eq(task.id, fileLink.taskId))
      .where(and(eq(task.projectId, projectId), eq(fileLink.projectId, projectId), taskCondition(access)));
    const decisions = await tx.select({ fileId: approval.targetId, versionId: approval.versionId, id: approval.id,
      state: approval.state, requestedAt: approval.createdAt, decidedAt: approval.decidedAt, approverId: approval.approverId,
      runId: approval.runId, runState: approvalRun.state }).from(approval)
      .leftJoin(approvalRun, and(eq(approvalRun.id, approval.runId), eq(approvalRun.projectId, projectId)))
      .where(and(eq(approval.projectId, projectId), eq(approval.targetKind, 'file')));
    return { folders, versions, tags: byFile(tags), tasks: byFile(tasks), decisions: byFile(decisions) };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

  const folders = new Map(data.folders.map(f => [f.id, f]));
  const sources = [];
  const files: string[] = [];
  let metadataSize = 0;
  const size = data.versions.reduce((total, { version: v }) => total + (v.linkUrl || v.remote ? 0 : v.size), 0);
  if (size > recordLimit || data.versions.length > 60000) throw unprocessable('Projektakte zu groß.');
  const exclusions = [
    'Visible storage files only. Excludes deleted or inaccessible content, task attachments and external targets.',
    'Nur sichtbare Ablagedateien. Gelöschte oder nicht zugängliche Inhalte, Aufgabenanhänge und externe Ziele fehlen.',
  ];
  const index = [...exclusions, 'Approved / Abgenommen = APPROVED', 'Current / Aktuell = CURRENT'];
  versions: for (const { file: f, version: v } of data.versions) {
    const path: string[] = [];
    const seen = new Set<string>();
    for (let id = f.folderId; id; ) {
      const parent = folders.get(id);
      if (!parent) continue versions;
      if (seen.has(id)) throw unprocessable('Ordnerpfad nicht verfügbar.');
      seen.add(id);
      path.unshift(parent.name);
      id = parent.parentId;
    }
    const decisions = (data.decisions.get(f.id) ?? []).filter(d => d.versionId === v.id);
    const approved = decisions.some(d => d.state === 'approved' && (!d.runId || d.runState === 'approved'));
    const current = f.currentVersionId === v.id;
    const label = [approved && 'APPROVED', current && 'CURRENT'].filter(Boolean).join('-') || 'HISTORY';
    // Keep untrusted path components out of ZIP entry names.
    const leaf = f.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100).replace(/[.]+$/, '') || 'file';
    const entry = v.linkUrl !== null || v.remote ? null : `${label}/${f.id}/v${v.number}-${v.id}-${leaf}`;
    if (entry) sources.push({ entry, storageKey: v.storageKey, size: v.size, sha256: v.sha256 });
    const item = JSON.stringify({ fileId: f.id, name: f.name, folderPath: path, versionId: v.id, version: v.number, createdAt: v.createdAt,
      current, approved, entry, omitted: entry ? null : 'external', size: v.size, sha256: v.sha256, decisions,
      tags: data.tags.get(f.id) ?? [], tasks: data.tasks.get(f.id) ?? [] });
    const line = `\n${label}  ${JSON.stringify([...path, f.name])}  #${v.number}  ${v.createdAt.toISOString()}\n${entry ?? 'External / Extern'}`;
    metadataSize += Buffer.byteLength(item) + Buffer.byteLength(line) + 2;
    if (metadataSize > 64 * 1024 ** 2) throw unprocessable('Projektverzeichnis zu groß.');
    files.push(item);
    index.push(line);
  }
  const header = JSON.stringify({ format: 'werft-file-record-v1', projectId, exportedAt: new Date(), exclusions });
  const manifest = Buffer.from(`${header.slice(0, -1)},"files":[${files.join(',')}]}`);
  const readme = Buffer.from(index.join('\n'));
  if (size + manifest.length + readme.length > recordLimit) throw unprocessable('Projektakte zu groß.');
  const archive = await recordZip(sources, { 'manifest.json': manifest, 'INDEX.txt': readme }, signal);
  return { ...archive, count: files.length };
}
