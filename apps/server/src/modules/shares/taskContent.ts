import { and, asc, eq, isNull } from 'drizzle-orm';
import type { PublicShareDto, SharedTaskFile, TaskShareScope } from '@werft/contracts';
import { db, schema as s } from '../../platform/db/index.js';
import { notFound } from '../../app/errors.js';
import { visibleAreas } from '../access/service.js';

export const emptyTaskScope: TaskShareScope = { files: false, properties: false, people: false, comments: false, subtasks: false };
export type FileKind = 'attachment' | 'file';
export type SharedFileUrl = (kind: FileKind, id: string) => Pick<SharedTaskFile, 'downloadUrl' | 'previewUrl' | 'officeUrl' | 'officePdfUrl'>;

/** Auch verknüpfte Dateien werden bei jedem Abruf auf ihren aktuellen Bereich geprüft. */
export async function taskFiles(projectId: string, taskId: string) {
  const attachments = await db.select().from(s.attachment).where(and(eq(s.attachment.projectId, projectId), eq(s.attachment.taskId, taskId), isNull(s.attachment.deletedAt))).orderBy(s.attachment.createdAt);
  const areas = await db.select().from(s.area).where(eq(s.area.projectId, projectId));
  const visible = visibleAreas(areas, new Set());
  const linked = await db.select({ file: s.file, version: s.fileVersion, areaId: s.folder.areaId }).from(s.fileLink)
    .innerJoin(s.file, eq(s.file.id, s.fileLink.fileId)).innerJoin(s.fileVersion, eq(s.fileVersion.id, s.file.currentVersionId))
    .leftJoin(s.folder, eq(s.folder.id, s.file.folderId))
    .where(and(eq(s.fileLink.projectId, projectId), eq(s.fileLink.taskId, taskId), isNull(s.file.deletedAt))).orderBy(s.file.name);
  return [
    ...attachments.map(a => ({ kind: 'attachment' as const, id: a.id, name: a.name, size: a.size, mime: a.mime, storageKey: a.storageKey })),
    ...linked.filter(f => !f.areaId || visible.has(f.areaId)).map(({ file, version }) => ({ kind: 'file' as const, id: file.id, name: file.name, size: version.size, mime: version.mime, storageKey: version.storageKey })),
  ];
}

/** Identische Darstellung für Entwurfsvorschau und öffentlichen Link; ausschließlich explizite DTO-Felder. */
export async function taskContent(projectId: string, taskId: string, scope: TaskShareScope, urls: SharedFileUrl): Promise<NonNullable<PublicShareDto['task']>> {
  const [task] = await db.select().from(s.task).where(and(eq(s.task.projectId, projectId), eq(s.task.id, taskId), isNull(s.task.archivedAt)));
  if (!task) throw notFound();
  const [status] = await db.select({ name: s.taskStatus.name }).from(s.taskStatus).where(eq(s.taskStatus.id, task.statusId));
  const checklist = await db.select({ text: s.checklistItem.text, done: s.checklistItem.done }).from(s.checklistItem).where(eq(s.checklistItem.taskId, taskId)).orderBy(s.checklistItem.position);
  const dto: NonNullable<PublicShareDto['task']> = { description: task.description, status: status?.name ?? '', done: !!task.completedAt, startDate: task.startDate, dueDate: task.dueDate, milestone: task.milestone, checklist };
  const names = new Map<string, string>();
  if (scope.people) {
    const members = await db.select({ id: s.user.id, name: s.user.name }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, projectId));
    members.forEach(m => names.set(m.id, m.name));
    const assigned = await db.select({ id: s.taskAssignee.userId }).from(s.taskAssignee).where(eq(s.taskAssignee.taskId, taskId));
    dto.assignees = assigned.map(a => names.get(a.id)).filter((n): n is string => !!n);
  }
  dto.description = dto.description?.replace(/<@([^>]+)>/g, (_m, id: string) => names.get(id) ?? 'Person') ?? null;
  if (scope.properties) {
    dto.properties = task.priority ? [{ name: 'Priorität', value: ({ 1: 'Dringend', 2: 'Hoch', 3: 'Mittel', 4: 'Niedrig' })[task.priority as 1 | 2 | 3 | 4] }] : [];
    const fields = await db.select().from(s.customField).where(eq(s.customField.projectId, projectId)).orderBy(s.customField.position);
    for (const f of fields) {
      if (f.listIds && !f.listIds.includes(task.listId)) continue;
      const v = task.fields?.[f.id];
      if (v === undefined || v === null || (f.kind === 'person' && !scope.people)) continue;
      // ADR 0238: Person ohne Konto – nur der Name, nur mit „Zuständige und Personennamen“
      // ADR 0239: mehrere Personen; Termin mit Datum und Titel
      const personNames = async () => {
        const out: string[] = [];
        for (const id of Array.isArray(v) ? v : [String(v)]) {
          const n = names.get(id) ?? (/^[0-9a-f-]{36}$/.test(id) ? (await db.select({ name: s.projectContact.name }).from(s.projectContact).where(and(eq(s.projectContact.id, id), eq(s.projectContact.projectId, projectId))))[0]?.name : undefined);
          if (n) out.push(n);
        }
        return out.length ? out.join(', ') : undefined;
      };
      const ev = f.kind === 'event' ? (await db.select({ title: s.projectEvent.title, day: s.projectEvent.startDay }).from(s.projectEvent).where(and(eq(s.projectEvent.id, String(v)), eq(s.projectEvent.projectId, projectId))))[0] : undefined;
      const value = f.kind === 'person' ? await personNames() : f.kind === 'event' ? (ev ? `${ev.day ? ev.day.split('-').reverse().join('.') + ' · ' : ''}${ev.title}` : undefined) : f.kind === 'select' ? f.options.find(o => o.id === v)?.name : f.kind === 'checkbox' ? (v ? 'Ja' : 'Nein') : String(v);
      if (value !== undefined) dto.properties.push({ name: f.name, value });
    }
    dto.labels = (await db.select({ name: s.label.name }).from(s.taskLabel).innerJoin(s.label, eq(s.label.id, s.taskLabel.labelId)).where(eq(s.taskLabel.taskId, taskId)).orderBy(s.label.name)).map(l => l.name);
  }
  if (scope.files) dto.files = (await taskFiles(projectId, taskId)).map(f => ({ id: `${f.kind}:${f.id}`, name: f.name, mime: f.mime, size: f.size, ...urls(f.kind, f.id) }));
  if (scope.comments) {
    const comments = await db.select().from(s.comment).where(and(eq(s.comment.taskId, taskId), isNull(s.comment.deletedAt))).orderBy(asc(s.comment.createdAt), asc(s.comment.id));
    dto.comments = comments.map(c => ({ body: [c.protocol && ({ quote: 'Zitat', comment: 'Kommentar', test: 'Testschritt', insight: 'Erkenntnis', decision: 'Entscheidung', update: 'Statusupdate' })[c.protocol.kind], c.body, c.protocol?.quote && [c.protocol.quote.name && 'Quelle: ' + c.protocol.quote.name, c.protocol.quote.occurredOn, c.protocol.quote.origin, c.protocol.quote.note && 'Eigene Einordnung: ' + c.protocol.quote.note].filter(Boolean).join('\n'), c.protocol?.expectation && 'Erwartetes Ergebnis: ' + c.protocol.expectation, c.protocol?.result && 'Beobachtung: ' + c.protocol.result, c.protocol?.kind === 'test' && 'Prüfstatus: ' + ({ pending: 'Noch offen', passed: 'Erfolgreich', failed: 'Fehler gefunden', blocked: 'Nicht durchführbar' })[c.protocol.status]].filter(Boolean).join('\n\n').replace(/<@([^>]+)>/g, (_m, id: string) => names.get(id) ?? 'Person'), at: c.createdAt.toISOString(), ...(scope.people && c.authorId && names.has(c.authorId) ? { author: names.get(c.authorId)! } : {}) }));
  }
  if (scope.subtasks) {
    const children = await db.select({ title: s.task.title, status: s.taskStatus.name, completedAt: s.task.completedAt, dueDate: s.task.dueDate }).from(s.task)
      .innerJoin(s.taskStatus, eq(s.taskStatus.id, s.task.statusId)).where(and(eq(s.task.projectId, projectId), eq(s.task.parentId, taskId), isNull(s.task.archivedAt))).orderBy(s.task.position);
    dto.subtasks = children.map(({ completedAt, ...c }) => ({ ...c, done: !!completedAt }));
  }
  return dto;
}
