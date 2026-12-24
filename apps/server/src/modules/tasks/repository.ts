import { seesStructure, taskCondition, type Access } from '../access/service.js';
import { scopeCondition, type AreaScope } from '../areas/service.js';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, or, sql as dsql, type SQL } from 'drizzle-orm';
import type { LabelDto, ProjectOverviewDto, SectionDto, TableQuery, TaskDto, TaskListDto, TaskStatusDto, TaskTablePageDto } from '@werft/contracts';
import { addDays } from '@werft/domain';
import { db, schema, type Tx } from '../../platform/db/index.js';

type Q = Tx | typeof db;
const { task, taskList, taskStatus, taskAssignee } = schema;

export function toListDto(r: typeof taskList.$inferSelect): TaskListDto {
  return { id: r.id, projectId: r.projectId, name: r.name, icon: r.icon, color: r.color, position: r.position, areaId: r.areaId, ownWorkflow: r.ownWorkflow, display: r.display, version: r.version };
}

export function toStatusDto(r: typeof taskStatus.$inferSelect): TaskStatusDto {
  return { id: r.id, listId: r.listId, name: r.name, category: r.category, position: r.position, color: r.color, icon: r.icon, wipLimit: r.wipLimit, version: r.version };
}

function toTaskDto(r: typeof task.$inferSelect, assigneeIds: string[], counts: Counts = NO_COUNTS, labelIds: string[] = [], dependsOn: string[] = []): TaskDto {
  return {
    id: r.id,
    projectId: r.projectId,
    number: r.number,
    listId: r.listId,
    sectionId: r.sectionId,
    parentId: r.parentId,
    title: r.title,
    description: r.description,
    descriptionDoc: r.descriptionDoc ?? null,
    statusId: r.statusId,
    boardPosition: r.boardPosition ?? null,
    completedAt: r.completedAt?.toISOString() ?? null,
    startDate: r.startDate,
    dueDate: r.dueDate,
    dueTime: r.dueDate ? (r.dueTime ?? null) : null,
    priority: r.priority,
    assigneeIds,
    commentCount: counts.comments,
    attachmentCount: counts.attachments,
    labelIds,
    milestone: r.milestone,
    repeat: r.repeat ?? null,
    repeatSpawned: r.repeatSpawned,
    fields: r.fields ?? {},
    accent: (r.accent as TaskDto['accent']) ?? null,
    cover: r.cover ? { y: r.cover.y, alt: r.cover.alt, ratio: r.cover.ratio, fileId: r.cover.fileId, v: r.cover.key.slice(-12) } : null,
    binding: r.eventBinding ?? null,
    dependsOn,
    blockers: counts.blockers,
    subtaskCount: counts.subtasks,
    subtaskDone: counts.subtasksDone,
    checklistCount: counts.checklist,
    checklistDone: counts.checklistDone,
    onOverview: !!r.pinnedAt,
    position: r.position,
    version: r.version,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

interface Counts {
  /** P26: offene Aufgaben, auf die diese wartet */
  blockers: number;
  comments: number;
  attachments: number;
  subtasks: number;
  subtasksDone: number;
  checklist: number;
  checklistDone: number;
}
const NO_COUNTS: Counts = { blockers: 0, comments: 0, attachments: 0, subtasks: 0, subtasksDone: 0, checklist: 0, checklistDone: 0 };

/** Zähler je Aufgabe (Kommentare, Anhänge, Unteraufgaben, Checkliste) – eine Abfrage für eine ganze Seite */
async function countsOf(q: Q, taskIds: string[]): Promise<Map<string, Counts>> {
  const map = new Map<string, Counts>();
  if (!taskIds.length) return map;
  const rows = await q.execute<{ task_id: string; blockers: number; comments: number; attachments: number; subtasks: number; subtasksDone: number; checklist: number; checklistDone: number }>(dsql`
    select t.id as task_id,
      (select count(*)::int from ${schema.taskDependency} d join ${task} b on b.id = d.depends_on_id
        where d.task_id = t.id and b.completed_at is null and b.archived_at is null) as blockers,
      (select count(*)::int from ${schema.comment} c where c.task_id = t.id and c.deleted_at is null) as comments,
      (select count(*)::int from ${schema.attachment} a where a.task_id = t.id and a.deleted_at is null) as attachments,
      (select count(*)::int from ${task} s where s.parent_id = t.id and s.archived_at is null) as subtasks,
      (select count(*)::int from ${task} s where s.parent_id = t.id and s.archived_at is null and s.completed_at is not null) as "subtasksDone",
      (select count(*)::int from ${schema.checklistItem} i where i.task_id = t.id) as checklist,
      (select count(*)::int from ${schema.checklistItem} i where i.task_id = t.id and i.done) as "checklistDone"
    from ${task} t where t.id in (${dsql.join(taskIds.map((id) => dsql`${id}::uuid`), dsql`, `)})`);
  for (const r of rows) map.set(r.task_id, r);
  return map;
}

/** P26: worauf Aufgaben warten (IDs) */
async function dependsOnOf(q: Q, taskIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!taskIds.length) return map;
  const rows = await q
    .select({ taskId: schema.taskDependency.taskId, on: schema.taskDependency.dependsOnId })
    .from(schema.taskDependency)
    .where(inArray(schema.taskDependency.taskId, taskIds))
    .orderBy(asc(schema.taskDependency.createdAt));
  for (const r of rows) (map.get(r.taskId) ?? map.set(r.taskId, []).get(r.taskId)!).push(r.on);
  return map;
}

async function labelsOf(q: Q, taskIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!taskIds.length) return map;
  const rows = await q
    .select({ taskId: schema.taskLabel.taskId, labelId: schema.taskLabel.labelId })
    .from(schema.taskLabel)
    .where(inArray(schema.taskLabel.taskId, taskIds))
    .orderBy(asc(schema.taskLabel.createdAt));
  for (const r of rows) (map.get(r.taskId) ?? map.set(r.taskId, []).get(r.taskId)!).push(r.labelId);
  return map;
}

async function assigneesOf(q: Q, taskIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!taskIds.length) return map;
  const rows = await q
    .select({ taskId: taskAssignee.taskId, userId: taskAssignee.userId })
    .from(taskAssignee)
    .where(inArray(taskAssignee.taskId, taskIds))
    .orderBy(asc(taskAssignee.createdAt), asc(taskAssignee.userId));
  for (const r of rows) (map.get(r.taskId) ?? map.set(r.taskId, []).get(r.taskId)!).push(r.userId);
  return map;
}

export async function lists(q: Q, projectId: string): Promise<TaskListDto[]> {
  const rows = await q
    .select()
    .from(taskList)
    .where(and(eq(taskList.projectId, projectId), isNull(taskList.archivedAt)))
    .orderBy(asc(taskList.position), asc(taskList.id));
  return rows.map(toListDto);
}

export async function statuses(q: Q, projectId: string): Promise<TaskStatusDto[]> {
  const rows = await q.select().from(taskStatus).where(eq(taskStatus.projectId, projectId)).orderBy(asc(taskStatus.position), asc(taskStatus.id));
  return rows.map(toStatusDto);
}

export async function getList(q: Q, projectId: string, listId: string, forUpdate = false) {
  const query = q.select().from(taskList).where(and(eq(taskList.projectId, projectId), eq(taskList.id, listId), isNull(taskList.archivedAt)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

export async function getStatus(q: Q, projectId: string, statusId: string) {
  const [row] = await q.select().from(taskStatus).where(and(eq(taskStatus.projectId, projectId), eq(taskStatus.id, statusId)));
  return row ?? null;
}

/** Wirksame Spalten einer Liste; ohne Liste nur die Projektvorgabe. */
export async function statusesForList(q: Q, projectId: string, listId?: string | null) {
  const list = listId ? await getList(q, projectId, listId) : null;
  return q.select().from(taskStatus).where(and(eq(taskStatus.projectId, projectId),
    list?.ownWorkflow ? eq(taskStatus.listId, list.id) : isNull(taskStatus.listId)))
    .orderBy(asc(taskStatus.position), asc(taskStatus.id));
}

export async function firstStatusOf(q: Q, projectId: string, category: 'open' | 'done', listId?: string | null) {
  const columns = await statusesForList(q, projectId, listId);
  return (category === 'done' ? columns.find(s => s.category === 'done') : columns.find(s => s.category !== 'done') ?? columns[0]) ?? null;
}

export async function defaultList(q: Q, projectId: string) {
  const [row] = await q
    .select()
    .from(taskList)
    .where(and(eq(taskList.projectId, projectId), isNull(taskList.archivedAt)))
    .orderBy(asc(taskList.position), asc(taskList.id))
    .limit(1);
  return row ?? null;
}

/** Projekt einer Aufgabe – nur zur Rechteprüfung; Inhalte erst danach laden */
export async function projectIdOfTask(q: Q, taskId: string): Promise<string | null> {
  const [row] = await q.select({ projectId: task.projectId }).from(task).where(and(eq(task.id, taskId), isNull(task.archivedAt)));
  return row?.projectId ?? null;
}

/** Auch archivierte Aufgaben (für Wiederherstellen) */
export async function projectIdOfTaskIncludingArchived(q: Q, taskId: string): Promise<string | null> {
  const [row] = await q.select({ projectId: task.projectId }).from(task).where(eq(task.id, taskId));
  return row?.projectId ?? null;
}

export async function projectIdOfStatus(q: Q, statusId: string): Promise<string | null> {
  const [row] = await q.select({ projectId: taskStatus.projectId }).from(taskStatus).where(eq(taskStatus.id, statusId));
  return row?.projectId ?? null;
}

/** Auch ausgeblendete Listen: eine wiederholte Zusammenführung muss ihr gespeichertes Ergebnis bekommen */
export async function projectIdOfListIncludingArchived(q: Q, listId: string): Promise<string | null> {
  const [row] = await q.select({ projectId: taskList.projectId }).from(taskList).where(eq(taskList.id, listId));
  return row?.projectId ?? null;
}

export async function projectIdOfList(q: Q, listId: string): Promise<string | null> {
  const [row] = await q.select({ projectId: taskList.projectId }).from(taskList).where(and(eq(taskList.id, listId), isNull(taskList.archivedAt)));
  return row?.projectId ?? null;
}

export async function getTaskRow(q: Q, projectId: string, taskId: string, forUpdate = false) {
  const query = q.select().from(task).where(and(eq(task.projectId, projectId), eq(task.id, taskId), isNull(task.archivedAt)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/** Viele Zeilen auf einmal in DTOs wandeln (Zuständige und Zähler in je einer Abfrage) */
export async function taskDtos(q: Q, rows: (typeof task.$inferSelect)[]): Promise<TaskDto[]> {
  const ids = rows.map((r) => r.id);
  const a = await assigneesOf(q, ids);
  const counts = await countsOf(q, ids);
  const labels = await labelsOf(q, ids);
  const deps = await dependsOnOf(q, ids);
  // W03: Titelbild nur, solange die Quelldatei existiert und nicht im Papierkorb liegt
  const coverFiles = [...new Set(rows.flatMap((r) => (r.cover ? [r.cover.fileId] : [])))];
  const live = coverFiles.length
    ? new Set((await q.select({ id: schema.file.id }).from(schema.file).where(and(inArray(schema.file.id, coverFiles), isNull(schema.file.deletedAt)))).map((f) => f.id))
    : null;
  return rows.map((r) => toTaskDto(r.cover && !live?.has(r.cover.fileId) ? { ...r, cover: null } : r, a.get(r.id) ?? [], counts.get(r.id), labels.get(r.id), deps.get(r.id)));
}

export async function getTaskDto(q: Q, projectId: string, taskId: string): Promise<TaskDto | null> {
  const row = await getTaskRow(q, projectId, taskId);
  if (!row) return null;
  return (await taskDtos(q, [row]))[0]!;
}

export async function lastPositionInList(q: Q, listId: string, excludeId?: string): Promise<string | null> {
  const [row] = await q
    .select({ position: task.position })
    .from(task)
    .where(and(eq(task.listId, listId), isNull(task.archivedAt), excludeId ? dsql`${task.id} <> ${excludeId}` : undefined))
    .orderBy(desc(task.position), desc(task.id))
    .limit(1);
  return row?.position ?? null;
}

/** Nachfolger einer Position in der Liste (für „einfügen nach …“) */
export async function nextPositionAfter(q: Q, listId: string, position: string, excludeId?: string): Promise<string | null> {
  const [row] = await q
    .select({ position: task.position })
    .from(task)
    .where(and(eq(task.listId, listId), isNull(task.archivedAt), gt(task.position, position), excludeId ? dsql`${task.id} <> ${excludeId}` : undefined))
    .orderBy(asc(task.position), asc(task.id))
    .limit(1);
  return row?.position ?? null;
}

export async function prevPositionBefore(q: Q, listId: string, position: string, excludeId?: string): Promise<string | null> {
  const [row] = await q
    .select({ position: task.position })
    .from(task)
    .where(and(eq(task.listId, listId), isNull(task.archivedAt), dsql`${task.position} < ${position}`, excludeId ? dsql`${task.id} <> ${excludeId}` : undefined))
    .orderBy(desc(task.position), desc(task.id))
    .limit(1);
  return row?.position ?? null;
}

export interface PageCursor {
  p: string;
  i: string;
}
export const encodeCursor = (c: PageCursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
export function decodeCursor(s: string | undefined): PageCursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as PageCursor;
    return typeof c.p === 'string' && typeof c.i === 'string' ? c : null;
  } catch {
    return null;
  }
}

/**
 * Aufgaben seitenweise (Leitlinie, Seite 9): stabile Sortierung nach Position und ID, opaker Cursor, feste
 * Obergrenze. `state` trennt offene und erledigte Aufgaben – Erledigtes wird nicht mit der offenen Liste geladen.
 */
export async function taskPage(
  q: Q,
  projectId: string,
  opts: { listId?: string; parentId?: string; state: 'open' | 'done'; after: PageCursor | null; limit: number; access?: Access; /** ADR 0370: only tasks finished since */ doneSince?: Date },
): Promise<{ items: TaskDto[]; next: string | null }> {
  const rows = await q
    .select()
    .from(task)
    .where(
      and(
        eq(task.projectId, projectId),
        isNull(task.archivedAt),
        opts.access ? taskCondition(opts.access) : undefined,
        opts.listId ? eq(task.listId, opts.listId) : undefined,
        // Unteraufgaben stehen in ihrer Aufgabe, nicht in der Liste (P8)
        opts.parentId ? eq(task.parentId, opts.parentId) : isNull(task.parentId),
        opts.state === 'open' ? isNull(task.completedAt) : isNotNull(task.completedAt),
        opts.state === 'done' && opts.doneSince ? gte(task.completedAt, opts.doneSince) : undefined,
        opts.after ? or(gt(task.position, opts.after.p), and(eq(task.position, opts.after.p), gt(task.id, opts.after.i))) : undefined,
      ),
    )
    .orderBy(asc(task.position), asc(task.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const last = page.at(-1);
  return {
    items: await taskDtos(q, page),
    next: rows.length > opts.limit && last ? encodeCursor({ p: last.position, i: last.id }) : null,
  };
}

export function toSectionDto(r: typeof schema.section.$inferSelect): SectionDto {
  return { id: r.id, listId: r.listId, name: r.name, position: r.position, version: r.version };
}

export async function sections(q: Q, projectId: string): Promise<SectionDto[]> {
  const rows = await q.select().from(schema.section).where(eq(schema.section.projectId, projectId)).orderBy(asc(schema.section.position), asc(schema.section.id));
  return rows.map(toSectionDto);
}

export function toLabelDto(r: typeof schema.label.$inferSelect): LabelDto {
  return { id: r.id, name: r.name, color: r.color as LabelDto['color'], version: r.version };
}

export async function labels(q: Q, projectId: string): Promise<LabelDto[]> {
  const rows = await q.select().from(schema.label).where(eq(schema.label.projectId, projectId)).orderBy(asc(schema.label.name));
  return rows.map(toLabelDto);
}

/** Listen mit Fortschritt (Aufgaben der obersten Ebene, ohne Gelöschte) – für den Snapshot */
export async function listsWithCounts(q: Q, projectId: string, access?: Access): Promise<TaskListDto[]> {
  // Zähler nur über sichtbare Aufgaben (P21: Gäste mit Aufgaben-Sicht)
  const cond = access ? taskCondition(access) : undefined;
  const rows = await q
    .select({
      list_id: task.listId,
      open: dsql<number>`count(*) filter (where ${task.completedAt} is null)::int`,
      done: dsql<number>`count(*) filter (where ${task.completedAt} is not null)::int`,
    })
    .from(task)
    .where(and(eq(task.projectId, projectId), isNull(task.archivedAt), isNull(task.parentId), cond))
    .groupBy(task.listId);
  const by = new Map(rows.map((r) => [r.list_id, r]));
  // Listen: sichtbarer Bereich – oder (Aufgaben-Sicht) eine sichtbare Aufgabe darin
  const withTasks = access?.tasks ? new Set((await q.selectDistinct({ id: task.listId }).from(task).where(and(eq(task.projectId, projectId), cond))).map((r) => r.id)) : null;
  const all = (await lists(q, projectId)).filter((l) => !access || seesStructure(access, l.areaId) || !!withTasks?.has(l.id));
  return all.map((l) => ({ ...l, openCount: by.get(l.id)?.open ?? 0, doneCount: by.get(l.id)?.done ?? 0 }));
}

/**
 * Projektübersicht (P9): nächste Termine (offen, heute bis + 14 Tage, höchstens 5), Überfälliges getrennt (höchstens 3, Anzahl gesamt),
 * Angeheftetes und Gesamtfortschritt. `today` kommt vom Browser (Zeitzone der Person).
 */
/** Audit 0.36 F07: offene Aufgabe mit mindestens einem offenen Vorgänger */
export const blockedCondition = () =>
  dsql`exists (select 1 from ${schema.taskDependency} d join ${task} b on b.id = d.depends_on_id where d.task_id = ${task.id} and b.completed_at is null and b.archived_at is null)`;
/** Audit 0.36 F07: dringend = Priorität dringend/hoch oder bis `soon` fällig (auch überfällig) */
export const urgentCondition = (soon: string) => dsql`(${task.priority} in (1, 2) or ${task.dueDate} <= ${soon})`;

export async function overview(q: Q, projectId: string, today: string, access?: Access, scope?: AreaScope): Promise<Omit<ProjectOverviewDto, 'items'>> {
  const soon = addDays(today, 3);
  const until = addDays(today, 14);
  // Audit 0.36 F01: gewählter Bereich (samt Unterbereichen) zusätzlich zum Zugriffsbereich
  const live = and(eq(task.projectId, projectId), isNull(task.archivedAt), access ? taskCondition(access) : undefined, scopeCondition(scope, task.areaId));
  // Nachprüfung R2: Kommendes und Überfälliges getrennt und knapp – die Übersicht soll nicht von Terminen verdrängt werden
  const upcomingRows = await q
    .select()
    .from(task)
    .where(and(live, isNull(task.completedAt), dsql`${task.dueDate} >= ${today} and ${task.dueDate} <= ${until}`))
    .orderBy(asc(task.dueDate), asc(task.position), asc(task.id))
    .limit(5);
  // Überfällig: das zuletzt fällig Gewordene zuerst (das Älteste ist meist schon bekannt)
  const overdueRows = await q
    .select()
    .from(task)
    .where(and(live, isNull(task.completedAt), dsql`${task.dueDate} < ${today}`))
    .orderBy(desc(task.dueDate), asc(task.position), asc(task.id))
    .limit(3);
  const pinnedRows = await q
    .select()
    .from(task)
    .where(and(live, dsql`${task.pinnedAt} is not null`))
    .orderBy(desc(task.pinnedAt))
    .limit(20);
  const [c] = await q
    .select({
      open: dsql<number>`count(*) filter (where ${task.completedAt} is null and ${task.parentId} is null)::int`,
      done: dsql<number>`count(*) filter (where ${task.completedAt} is not null and ${task.parentId} is null)::int`,
      overdue: dsql<number>`count(*) filter (where ${task.completedAt} is null and ${task.dueDate} < ${today})::int`,
    })
    .from(task)
    .where(live);
  // Audit 0.36 F08: nächster offener Meilenstein, unabhängig vom 14-Tage-Fenster (Überfälliges zuerst); alle am selben Tag
  const [nextDay] = await q
    .select({ d: task.dueDate })
    .from(task)
    .where(and(live, isNull(task.completedAt), eq(task.milestone, true), isNotNull(task.dueDate)))
    .orderBy(asc(task.dueDate))
    .limit(1);
  const milestoneRows = nextDay?.d
    ? await q
        .select()
        .from(task)
        .where(and(live, isNull(task.completedAt), eq(task.milestone, true), eq(task.dueDate, nextDay.d)))
        .orderBy(asc(task.position), asc(task.id))
        .limit(5)
    : [];
  // Audit 0.36 F07: was stockt – blockiert (offener Vorgänger) und dringend ohne Zuständige
  const open = and(live, isNull(task.completedAt), isNull(task.parentId));
  const blockedWhere = and(open, blockedCondition());
  const unassignedWhere = and(open, urgentCondition(soon), dsql`not exists (select 1 from ${taskAssignee} a where a.task_id = ${task.id})`);
  const [att] = await q
    .select({
      blocked: dsql<number>`count(*) filter (where ${blockedWhere})::int`,
      unassigned: dsql<number>`count(*) filter (where ${unassignedWhere})::int`,
    })
    .from(task)
    .where(open);
  const blockedRows = att?.blocked ? await q.select().from(task).where(blockedWhere).orderBy(dsql`${task.dueDate} asc nulls last`, asc(task.position), asc(task.id)).limit(3) : [];
  // Briefing AF15: je blockierter Aufgabe der (sichtbare) offene Vorgänger, auf den sie wartet – direkt zu öffnen
  const dep = schema.taskDependency;
  const waits = blockedRows.length
    ? await q
        .select({ taskId: dep.taskId, id: task.id, title: task.title })
        .from(dep)
        .innerJoin(task, eq(task.id, dep.dependsOnId))
        .where(and(inArray(dep.taskId, blockedRows.map((r) => r.id)), isNull(task.completedAt), isNull(task.archivedAt), access ? taskCondition(access) : undefined))
        .orderBy(dsql`${task.dueDate} asc nulls last`, asc(task.position))
    : [];
  const waitingOn = blockedRows.map((r) => waits.find((w) => w.taskId === r.id)).filter((w): w is (typeof waits)[number] => !!w);
  const unassignedRows = att?.unassigned ? await q.select().from(task).where(unassignedWhere).orderBy(dsql`${task.dueDate} asc nulls last`, dsql`${task.priority} asc nulls last`, asc(task.position)).limit(3) : [];
  return {
    milestones: await taskDtos(q, milestoneRows),
    attention: {
      blocked: Number(att?.blocked ?? 0),
      blockedTasks: await taskDtos(q, blockedRows),
      waitingOn,
      unassigned: Number(att?.unassigned ?? 0),
      unassignedTasks: await taskDtos(q, unassignedRows),
      decisions: 0,
      decisionTopics: [],
      approvals: 0,
      approvalItems: [],
      feedback: 0,
      feedbackFiles: [],
    },
    upcoming: await taskDtos(q, upcomingRows),
    overdueTasks: await taskDtos(q, overdueRows),
    pinned: await taskDtos(q, pinnedRows),
    overdue: Number(c?.overdue ?? 0),
    open: Number(c?.open ?? 0),
    done: Number(c?.done ?? 0),
  };
}

/* ---------- Ansichten (P16): Tabelle und Kalender ---------- */

/**
 * Tabelle: filtern und sortieren auf dem Server, seitenweise über `offset` (Ansicht, kein Live-Cursor – Clients laden
 * bei Ereignissen neu). Nur Aufgaben der obersten Ebene; Zugriffsbereich wie überall.
 */
export async function taskTable(q: Q, projectId: string, query: TableQuery, access?: Access, area?: AreaScope): Promise<TaskTablePageDto> {
  const today = query.today ?? new Date().toISOString().slice(0, 10);
  const like = query.q ? `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  // P25: „42“, „#42“ oder „KURS-42“ findet auch die Aufgabe mit dieser Nummer
  const num = query.q ? /^(?:#|[A-Za-z][A-Za-z0-9]{1,5}-)?(\d{1,7})$/.exec(query.q)?.[1] : undefined;
  const where = and(
    eq(task.projectId, projectId),
    scopeCondition(area, task.areaId),
    isNull(task.archivedAt),
    isNull(task.parentId),
    access ? taskCondition(access) : undefined,
    query.state === 'open' ? isNull(task.completedAt) : query.state === 'done' ? isNotNull(task.completedAt) : undefined,
    like ? (num ? dsql`(${task.title} ilike ${like} or ${task.number} = ${Number(num)})` : dsql`${task.title} ilike ${like}`) : undefined,
    query.status?.length ? inArray(task.statusId, query.status) : undefined,
    query.lists?.length ? inArray(task.listId, query.lists) : undefined,
    query.label ? dsql`exists (select 1 from ${schema.taskLabel} l where l.task_id = ${task.id} and l.label_id = ${query.label})` : undefined,
    query.assignee === 'none'
      ? dsql`not exists (select 1 from ${taskAssignee} a where a.task_id = ${task.id})`
      : query.assignee
        ? dsql`exists (select 1 from ${taskAssignee} a where a.task_id = ${task.id} and a.user_id = ${query.assignee})`
        : undefined,
    query.priority === 'none' ? isNull(task.priority) : query.priority ? eq(task.priority, Number(query.priority)) : undefined,
    // ADR 0227: Beteiligte (Kontakte ohne Konto, `link_role`); die Route lässt das nur mit Personendaten-Recht durch
    query.contact === 'none'
      ? dsql`not exists (select 1 from ${schema.linkRole} r where r.target_kind = 'task' and r.target_id = ${task.id} and r.contact_id is not null${query.role ? dsql` and lower(r.role) = lower(${query.role})` : dsql``})`
      : query.contact || query.role
        ? dsql`exists (select 1 from ${schema.linkRole} r where r.target_kind = 'task' and r.target_id = ${task.id} and r.contact_id is not null${query.contact ? dsql` and r.contact_id = ${query.contact}` : dsql``}${query.role ? dsql` and lower(r.role) = lower(${query.role})` : dsql``})`
        : undefined,
    query.blocked ? blockedCondition() : undefined,
    query.urgent ? urgentCondition(addDays(today, 3)) : undefined,
    query.due === 'overdue'
      ? and(isNull(task.completedAt), dsql`${task.dueDate} < ${today}`)
      : query.due === 'today'
        ? eq(task.dueDate, today)
        : query.due === 'week'
          ? dsql`${task.dueDate} between ${today} and ${addDays(today, 6)}`
          : query.due === 'none'
            ? isNull(task.dueDate)
            : query.due === 'any'
              ? isNotNull(task.dueDate)
              : undefined,
    query.milestone ? eq(task.milestone, true) : undefined,
    query.unplanned ? and(isNull(task.dueDate), isNull(task.startDate)) : undefined,
  );
  // P18: Filter auf ein eigenes Feld (Auswahl, Person, Ja/Nein oder leer)
  let fieldFilter: SQL | undefined;
  if (query.field) {
    const [fid, value] = [query.field.slice(0, 36), query.field.slice(37)];
    // ADR 0239: Listen (mehrere Personen) enthalten den Wert
    fieldFilter = value === 'none' ? dsql`not (${task.fields} ? ${fid}::text)` : value === 'true' ? dsql`(${task.fields}->${fid}::text) = 'true'::jsonb` : dsql`(${task.fields}->>${fid}::text = ${value} or (jsonb_typeof(${task.fields}->${fid}::text) = 'array' and ${task.fields}->${fid}::text @> jsonb_build_array(${value}::text)))`;
  }
  const d = query.dir === 'desc' ? 'desc' : 'asc';
  const by = (col: unknown, nullsLast = false) => dsql`${col} ${dsql.raw(d)}${dsql.raw(nullsLast ? ' nulls last' : '')}`;
  const order = {
    position: [dsql`${taskList.position} ${dsql.raw(d)}`, dsql`${task.position} ${dsql.raw(d)}`],
    list: [dsql`${taskList.position} ${dsql.raw(d)}`, dsql`${task.position} asc`],
    title: [by(dsql`lower(${task.title})`)],
    status: [by(taskStatus.position), dsql`${taskList.position} asc`, dsql`${task.position} asc`],
    due: [by(task.dueDate, true)],
    start: [by(task.startDate, true)],
    priority: [by(task.priority, true)],
    created: [by(task.createdAt)],
    updated: [by(task.updatedAt)],
    number: [by(task.number)],
  }[query.sort as Exclude<TableQuery['sort'], `f:${string}`>] ?? (await fieldOrder(q, projectId, query.sort.slice(2), d));
  const filtered = fieldFilter ? and(where, fieldFilter) : where;
  const rows = await q
    .select({ t: task })
    .from(task)
    .innerJoin(taskList, eq(taskList.id, task.listId))
    .innerJoin(taskStatus, eq(taskStatus.id, task.statusId))
    .where(filtered)
    .orderBy(...order, asc(task.id))
    .limit(query.limit)
    .offset(query.offset);
  const [c] = await q.select({ n: dsql<number>`count(*)::int` }).from(task).where(filtered);
  const listCounts = query.assignee ? await q.select({listId:task.listId,total:dsql<number>`count(*)::int`}).from(task).where(filtered).groupBy(task.listId) : undefined;
  return { items: await taskDtos(q, rows.map((r) => r.t)), total: Number(c?.n ?? 0), ...(listCounts?{listCounts}:{} ) };
}

/** Sortieren nach eigenem Feld (P18) je Art; leere Werte zuletzt. Unbekanntes Feld → Listenreihenfolge. */
async function fieldOrder(q: Q, projectId: string, fid: string, d: 'asc' | 'desc'): Promise<SQL[]> {
  const [f] = await q.select().from(schema.customField).where(and(eq(schema.customField.projectId, projectId), eq(schema.customField.id, fid)));
  const dir = dsql.raw(`${d} nulls last`);
  const v = dsql`${task.fields}->>${fid}::text`;
  const first = dsql`(case when jsonb_typeof(${task.fields}->${fid}::text) = 'array' then ${task.fields}->${fid}::text->>0 else ${task.fields}->>${fid}::text end)`;
  const tail = [dsql`${taskList.position} asc`, dsql`${task.position} asc`];
  if (!f) return tail;
  const expr = {
    text: dsql`lower(${v})`,
    number: dsql`(${v})::numeric`,
    date: dsql`(${v})::date`,
    checkbox: dsql`(${v})::boolean`,
    select: dsql`array_position(string_to_array(${f.options.map((o) => o.id).join(',')}, ','), ${v})`,
    // ADR 0238/0239: Mitglied oder Person ohne Konto (Kontakt); bei mehreren die erste
    person: dsql`coalesce((select lower(u.name) from ${schema.user} u where u.id = ${first}), (select lower(c.name) from ${schema.projectContact} c where c.id::text = ${first}))`,
    // ADR 0239: nach Tag des Termins
    event: dsql`(select e.start_day from ${schema.projectEvent} e where e.id::text = ${v})`,
  }[f.kind];
  return [dsql`${expr} ${dir}`, ...tail];
}

/** Kalender: Aufgaben (auch Unteraufgaben und Erledigte) mit Termin im Zeitraum */
export async function calendar(q: Q, projectId: string, from: string, to: string, lists: string[] | undefined, access?: Access, span = false): Promise<TaskDto[]> {
  const rows = await q
    .select()
    .from(task)
    .where(
      and(
        eq(task.projectId, projectId),
        isNull(task.archivedAt),
        span
          ? dsql`coalesce(${task.startDate}, ${task.dueDate}) <= ${to} and coalesce(${task.dueDate}, ${task.startDate}) >= ${from}`
          : dsql`${task.dueDate} between ${from} and ${to}`,
        lists?.length ? inArray(task.listId, lists) : undefined,
        access ? taskCondition(access) : undefined,
      ),
    )
    .orderBy(span ? asc(dsql`coalesce(${task.startDate}, ${task.dueDate})`) : asc(task.dueDate), asc(task.position), asc(task.id))
    .limit(2000);
  return taskDtos(q, rows);
}

/** W13 (Grundlage): eigene offene Aufgaben (zugewiesen), nur Sichtbares, Termin zuerst */
export async function myOpenTasks(q: Q, projectId: string, userId: string, access: Access, limit = 5) {
  return q
    .select({ id: task.id, title: task.title, dueDate: task.dueDate })
    .from(task)
    .where(
      and(
        eq(task.projectId, projectId),
        isNull(task.archivedAt),
        isNull(task.completedAt),
        dsql`exists (select 1 from ${schema.taskAssignee} a where a.task_id = ${task.id} and a.user_id = ${userId})`,
        taskCondition(access),
      ),
    )
    .orderBy(dsql`${task.dueDate} asc nulls last`, asc(task.position))
    .limit(limit);
}
