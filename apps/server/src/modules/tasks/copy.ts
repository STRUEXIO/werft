import { copyDescription, descriptionText,copyTaskRepeat,isPlausibleDay } from '@werft/domain';
import { unprocessable } from '../../app/errors.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { seesStructure } from '../access/service.js';
import { mapArea } from '../areas/copy.js';
import { mapFieldValues } from '../fields/copy.js';
import { chunked, type CopyRun } from '../templates/types.js';
import { fillBoard } from './service.js';

const { task, taskList, taskStatus, section, taskAssignee } = schema;
const shift = (run: CopyRun, day: string | null) => (day && run.shiftDays ? addDays(day, run.shiftDays) : day);

/** Status (structure – always, in order) */
export async function copyStatuses(run: CopyRun) {
  const rows = (await run.tx.select().from(taskStatus).where(eq(taskStatus.projectId, run.from))).filter(s => !s.listId || run.maps.list.has(s.listId));
  for (const r of rows) run.maps.status.set(r.id, randomUUID());
  await run.tx.insert(taskStatus).values(
    rows.map((r) => ({ id: run.maps.status.get(r.id)!, workspaceId: run.workspaceId, projectId: run.to, name: r.name, listId: r.listId ? run.maps.list.get(r.listId)! : null, category: r.category, position: r.position, color: r.color, icon: r.icon, wipLimit: r.wipLimit })),
  );
}

/** Lists and sections (visible, unarchived) */
export async function copyLists(run: CopyRun) {
  const lists = (await run.tx.select().from(taskList).where(and(eq(taskList.projectId, run.from), isNull(taskList.archivedAt)))).filter((l) => seesStructure(run.access, l.areaId));
  for (const l of lists) run.maps.list.set(l.id, randomUUID());
  if (lists.length)
    await run.tx.insert(taskList).values(lists.map((l) => ({ id: run.maps.list.get(l.id)!, workspaceId: run.workspaceId, projectId: run.to, name: l.name, color: l.color, icon: l.icon, ownWorkflow: l.ownWorkflow, display: l.display, position: l.position, areaId: mapArea(run, l.areaId) })));
  const secs = (await run.tx.select().from(section).where(eq(section.projectId, run.from))).filter((x) => run.maps.list.has(x.listId));
  for (const x of secs) run.maps.section.set(x.id, randomUUID());
  if (secs.length)
    await run.tx.insert(section).values(secs.map((x) => ({ id: run.maps.section.get(x.id)!, workspaceId: run.workspaceId, projectId: run.to, listId: run.maps.list.get(x.listId)!, name: x.name, position: x.position })));
}

/** Copiable tasks (visible, not deleted, in copied lists; done as desired) */
export async function sourceTasks(run: Pick<CopyRun, 'tx' | 'from' | 'access' | 'include'>) {
  const rows = (await run.tx.select().from(task).where(and(eq(task.projectId, run.from), isNull(task.archivedAt))).orderBy(asc(task.position), asc(task.id))).filter((t) => run.access.sees(t.areaId));
  // Completed predecessors of a repetition are progress – the series continues the open successor (P19)
  if (run.include.done !== 'skip') return rows.filter((t) => !(t.completedAt && t.repeatSpawned));
  const skipped = new Set(rows.filter((t) => t.completedAt && !t.parentId).map((t) => t.id));
  return rows.filter((t) => !t.completedAt && !(t.parentId && skipped.has(t.parentId)));
}

/** Tasks with subtasks; completed open again, dates postponed, comments/attachments/history never */
export async function copyTasks(run: CopyRun) {
  if (!run.include.tasks) return;
  const rows = (await sourceTasks(run)).filter((t) => run.maps.list.has(t.listId));
  const statuses = await run.tx.select().from(taskStatus).where(eq(taskStatus.projectId, run.from)).orderBy(asc(taskStatus.position));
  const category = new Map(statuses.map((s) => [s.id, s.category]));
  const firstOpen = statuses.find((s) => s.category === 'open') ?? statuses[0]!;
  const tops = rows.filter((t) => !t.parentId);
  const subs = rows.filter((t) => t.parentId && rows.some((p) => p.id === t.parentId));
  for (const t of [...tops, ...subs]) run.maps.task.set(t.id, randomUUID());
  const values = (list: typeof rows) =>
    list.map((t) => {
      const reopen = !!t.completedAt;
      const original = statuses.find(s => s.id === t.statusId)!;
      const columns = statuses.filter(s => s.listId === original.listId);
      const initial = columns.find(s => s.category !== 'done') ?? columns[0]!;
      const status = reopen || category.get(t.statusId) === 'done' ? initial.id : t.statusId;
      const repeat=copyTaskRepeat(t.repeat,run.shiftDays??0);
      if(repeat&&[repeat.until,...(repeat.exceptions??[])].some(day=>day&&!isPlausibleDay(day)))throw unprocessable('Durch diese Terminverschiebung liegt eine Wiederholungsfrist außerhalb von 1900–2999.');
      return {
        id: run.maps.task.get(t.id)!,
        workspaceId: run.workspaceId,
        projectId: run.to,
        listId: run.maps.list.get(t.listId)!,
        sectionId: t.sectionId ? (run.maps.section.get(t.sectionId) ?? null) : null,
        parentId: t.parentId ? run.maps.task.get(t.parentId)! : null,
        title: t.title,
        description: t.descriptionDoc ? descriptionText(copyDescription(t.descriptionDoc)!) : t.description,
        descriptionDoc: copyDescription(t.descriptionDoc),
        statusId: run.maps.status.get(status)!,
        completedAt: null,
        startDate: shift(run, t.startDate),
        dueDate: shift(run, t.dueDate),
        dueTime: t.dueDate ? t.dueTime : null,
        priority: t.priority,
        milestone: t.milestone,
        repeat,
        // W03: Accent color with; cover image only via copyCovers (if the source file comes along)
        accent: t.accent,
        fields: mapFieldValues(run, t.fields),
        // Templates G05: Specialist role and deadline rule migrate with (dates themselves shifts `shift`)
        roleKey: t.roleKey,
        anchorRule: t.anchorRule,
        // ADR 0114: Schedule binding – Schedule ID maps `copyEvents` afterwards (`remapBindings`)
        eventBinding: t.eventBinding,
        position: t.position,
        // ADR 0172: Board position remains in the same column; who falls back to “open” ranks by list
        boardPosition: t.parentId || status !== t.statusId ? null : t.boardPosition,
        createdBy: run.actorId,
      };
    });
  await chunked(values(tops), 500, (part) => run.tx.insert(task).values(part));
  await chunked(values(subs), 500, (part) => run.tx.insert(task).values(part));
  // ADR 0172: whoever fell into another column ranks by list order
  await fillBoard(run.tx, run.to);
  if (run.include.assignees) {
    const rowsA = await run.tx.select({ taskId: taskAssignee.taskId, userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.projectId, run.from));
    const a = rowsA.filter((x) => run.maps.task.has(x.taskId) && run.members.has(x.userId)).map((x) => ({ projectId: run.to, taskId: run.maps.task.get(x.taskId)!, userId: x.userId }));
    await chunked(a, 1000, (part) => run.tx.insert(taskAssignee).values(part));
  }
}

/** Early start or date of the tasks that would come along – reference for “postpone dates” */
export async function anchorDay(run: Pick<CopyRun, 'tx' | 'from' | 'access' | 'include'>): Promise<string | null> {
  let min: string | null = null;
  for (const t of await sourceTasks(run)) for (const d of [t.startDate, t.dueDate]) if (d && (!min || d < min)) min = d;
  return min;
}

/** P26: Dependencies between copied tasks come with (others omitted) */
export async function copyDependencies(run: CopyRun) {
  if (!run.maps.task.size) return;
  const rows = await run.tx.select({ taskId: schema.taskDependency.taskId, on: schema.taskDependency.dependsOnId }).from(schema.taskDependency).where(eq(schema.taskDependency.projectId, run.from));
  const values = rows
    .filter((r) => run.maps.task.has(r.taskId) && run.maps.task.has(r.on))
    .map((r) => ({ projectId: run.to, taskId: run.maps.task.get(r.taskId)!, dependsOnId: run.maps.task.get(r.on)!, createdBy: run.actorId }));
  await chunked(values, 1000, (part) => run.tx.insert(schema.taskDependency).values(part));
}
