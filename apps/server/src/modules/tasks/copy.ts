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

/** Status (Struktur – immer, in Reihenfolge) */
export async function copyStatuses(run: CopyRun) {
  const rows = (await run.tx.select().from(taskStatus).where(eq(taskStatus.projectId, run.from))).filter(s => !s.listId || run.maps.list.has(s.listId));
  for (const r of rows) run.maps.status.set(r.id, randomUUID());
  await run.tx.insert(taskStatus).values(
    rows.map((r) => ({ id: run.maps.status.get(r.id)!, workspaceId: run.workspaceId, projectId: run.to, name: r.name, listId: r.listId ? run.maps.list.get(r.listId)! : null, category: r.category, position: r.position, color: r.color, icon: r.icon, wipLimit: r.wipLimit })),
  );
}

/** Listen und Abschnitte (sichtbare, nicht archivierte) */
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

/** Kopierbare Aufgaben (sichtbar, nicht gelöscht, in kopierten Listen; Erledigtes je nach Wahl) */
export async function sourceTasks(run: Pick<CopyRun, 'tx' | 'from' | 'access' | 'include'>) {
  const rows = (await run.tx.select().from(task).where(and(eq(task.projectId, run.from), isNull(task.archivedAt))).orderBy(asc(task.position), asc(task.id))).filter((t) => run.access.sees(t.areaId));
  // Erledigte Vorgänger einer Wiederholung sind Verlauf – die Serie trägt die offene Nachfolgerin weiter (P19)
  if (run.include.done !== 'skip') return rows.filter((t) => !(t.completedAt && t.repeatSpawned));
  const skipped = new Set(rows.filter((t) => t.completedAt && !t.parentId).map((t) => t.id));
  return rows.filter((t) => !t.completedAt && !(t.parentId && skipped.has(t.parentId)));
}

/** Aufgaben mit Unteraufgaben; Erledigtes wieder offen, Termine verschoben, Kommentare/Anhänge/Verlauf nie */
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
        // W03: Akzentfarbe mit; Titelbild nur über copyCovers (wenn die Quelldatei mitkommt)
        accent: t.accent,
        fields: mapFieldValues(run, t.fields),
        // Vorlagen G05: Fachrolle und Stichtag-Regel wandern mit (Termine selbst verschiebt `shift`)
        roleKey: t.roleKey,
        anchorRule: t.anchorRule,
        // ADR 0114: Terminbindung – Termin-ID bildet `copyEvents` danach ab (`remapBindings`)
        eventBinding: t.eventBinding,
        position: t.position,
        // ADR 0172: Boardposition bleibt in derselben Spalte; wer zurück nach „offen“ fällt, reiht sich nach Liste ein
        boardPosition: t.parentId || status !== t.statusId ? null : t.boardPosition,
        createdBy: run.actorId,
      };
    });
  await chunked(values(tops), 500, (part) => run.tx.insert(task).values(part));
  await chunked(values(subs), 500, (part) => run.tx.insert(task).values(part));
  // ADR 0172: wer in eine andere Spalte fiel, reiht sich nach Listenreihenfolge ein
  await fillBoard(run.tx, run.to);
  if (run.include.assignees) {
    const rowsA = await run.tx.select({ taskId: taskAssignee.taskId, userId: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.projectId, run.from));
    const a = rowsA.filter((x) => run.maps.task.has(x.taskId) && run.members.has(x.userId)).map((x) => ({ projectId: run.to, taskId: run.maps.task.get(x.taskId)!, userId: x.userId }));
    await chunked(a, 1000, (part) => run.tx.insert(taskAssignee).values(part));
  }
}

/** Frühester Beginn bzw. Termin der Aufgaben, die mitkämen – Bezug für „Termine verschieben“ */
export async function anchorDay(run: Pick<CopyRun, 'tx' | 'from' | 'access' | 'include'>): Promise<string | null> {
  let min: string | null = null;
  for (const t of await sourceTasks(run)) for (const d of [t.startDate, t.dueDate]) if (d && (!min || d < min)) min = d;
  return min;
}

/** P26: Abhängigkeiten zwischen mitkopierten Aufgaben kommen mit (andere entfallen) */
export async function copyDependencies(run: CopyRun) {
  if (!run.maps.task.size) return;
  const rows = await run.tx.select({ taskId: schema.taskDependency.taskId, on: schema.taskDependency.dependsOnId }).from(schema.taskDependency).where(eq(schema.taskDependency.projectId, run.from));
  const values = rows
    .filter((r) => run.maps.task.has(r.taskId) && run.maps.task.has(r.on))
    .map((r) => ({ projectId: run.to, taskId: run.maps.task.get(r.taskId)!, dependsOnId: run.maps.task.get(r.on)!, createdBy: run.actorId }));
  await chunked(values, 1000, (part) => run.tx.insert(schema.taskDependency).values(part));
}
