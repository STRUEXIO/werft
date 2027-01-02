import type { HolidayRegion } from '@werft/domain';
import { workdayAxis } from './workdayAxis.js';

export interface ScheduledTask {
  id: string;
  title: string;
  startDate: string | null;
  dueDate: string | null;
  dependsOn: string[];
  fixed: boolean;
}

export interface ScheduleConflict {
  taskId: string;
  predecessorId: string;
  dueDate: string | null;
  startDate: string | null;
  predecessorDueDate: string | null;
}

export interface ScheduleMove {
  taskId: string;
  from: string | null;
  to: string;
  startFrom?: string | null;
  startTo?: string;
}

const day = (value: string) => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86_400_000);
const date = (value: number) => new Date(value * 86_400_000).toISOString().slice(0, 10);

/** List conflicts over the complete visible project graph. */
export function scheduleConflicts(tasks: ScheduledTask[]): ScheduleConflict[] {
  const byId = new Map(tasks.map(task => [task.id, task]));
  return tasks.flatMap(task => task.dependsOn.flatMap(predecessorId => {
    const predecessor = byId.get(predecessorId);
    const boundary = task.startDate ?? task.dueDate;
    if (!predecessor || !predecessor.dueDate || !boundary || day(boundary) > day(predecessor.dueDate)) return [];
    return [{ taskId: task.id, predecessorId, dueDate: task.dueDate, startDate: task.startDate, predecessorDueDate: predecessor.dueDate }];
  }));
}

/** Move only descendants affected by the changed deadline, preserving fixed dates. */
export function planSchedule(tasks: ScheduledTask[], changed: { taskId: string; dueDate: string; startDate?: string }, canMove: (id: string) => boolean, region?: HolidayRegion) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (!byId.has(changed.taskId) || !canMove(changed.taskId)) throw new Error('Task is unavailable');
  const first = tasks.reduce((min, t) => {
    const start = t.startDate ?? t.dueDate;
    return start && start < min ? start : min;
  }, changed.startDate ?? changed.dueDate);
  const axis = region ? workdayAxis(first, region) : undefined;
  const planned = new Map(tasks.map(task => [task.id, task.dueDate]));
  const plannedStart = new Map(tasks.map(task => [task.id, task.startDate]));
  planned.set(changed.taskId, changed.dueDate);
  if (changed.startDate !== undefined) plannedStart.set(changed.taskId, changed.startDate);
  const successors = new Map<string, string[]>();
  for (const task of tasks) for (const predecessorId of task.dependsOn)
    successors.set(predecessorId, [...(successors.get(predecessorId) ?? []), task.id]);
  const affected = new Set([changed.taskId]);
  const queue = [changed.taskId];
  for (let i = 0; i < queue.length; i++) for (const id of successors.get(queue[i]!) ?? []) {
    if (!affected.has(id)) { affected.add(id); queue.push(id); }
  }
  const unresolved = new Set<string>();
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string) => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new Error('Dependency cycle');
    visiting.add(id);
    const task = byId.get(id)!;
    for (const predecessorId of task.dependsOn) if (affected.has(predecessorId)) visit(predecessorId);
    if (id !== changed.taskId) {
      const required = task.dependsOn.reduce<number | null>((latest, predecessorId) => {
        const predecessorDate = planned.get(predecessorId);
        if (!predecessorDate) return latest;
        const next = axis ? axis.date(axis.end(predecessorDate) + 1) : undefined;
        const candidate = axis ? (next ? day(next) : Infinity) : day(predecessorDate) + 1;
        return latest === null ? candidate : Math.max(latest, candidate);
      }, null);
      const own = planned.get(id);
      const boundary = plannedStart.get(id) ?? own;
      if (required !== null && (!boundary || day(boundary) < required)) {
        if (task.fixed || !canMove(id) || !own || required > day('9999-12-31')) unresolved.add(id);
        else if (plannedStart.get(id)) {
          const start = date(required);
          const span = axis ? Math.max(0, axis.end(own) - axis.start(boundary!)) : day(own) - day(boundary!);
          const finish = axis ? axis.date(axis.start(start) + span)
            : required + span <= day('9999-12-31') ? date(required + span) : null;
          if (!finish) unresolved.add(id);
          else {
            plannedStart.set(id, start);
            planned.set(id, finish);
          }
        } else planned.set(id, date(required));
      }
      if (task.dependsOn.some(predecessorId => !byId.has(predecessorId))) unresolved.add(id);
    }
    visiting.delete(id);
    done.add(id);
  };
  for (const id of affected) visit(id);
  // The traversal finishes predecessors first, independent of the database scan order.
  const moves = [...done].flatMap(id => {
    const task = byId.get(id)!;
    const to = planned.get(task.id);
    if (!to || !canMove(task.id) || (to === task.dueDate && plannedStart.get(task.id) === task.startDate)) return [];
    const startTo = plannedStart.get(task.id);
    return [{ taskId: task.id, from: task.dueDate, to, ...(startTo && startTo !== task.startDate ? { startFrom: task.startDate, startTo } : {}) }];
  });
  const resultTasks = tasks.map(task => ({ ...task, startDate: plannedStart.get(task.id) ?? null, dueDate: planned.get(task.id) ?? null }));
  const conflicts = scheduleConflicts(resultTasks).filter(conflict => affected.has(conflict.taskId));
  return { axis, moves, conflicts, unresolved: [...unresolved], affectedTaskIds: [...affected] };
}

/** Inclusive durations, finish-to-start edges and a shared virtual finish. */
export function criticalPath(tasks: (ScheduledTask & { milestone: boolean })[], region?: HolidayRegion) {
  if (!tasks.length) return null;
  const nodes = new Map(tasks.map(t => [t.id, t]));
  const successors = new Map<string, string[]>();
  const pending = new Map<string, number>();
  const order: string[] = [];
  for (const t of tasks) {
    if (!t.dueDate || (!t.milestone && !t.startDate) || (t.startDate && t.startDate > t.dueDate)) return null;
    pending.set(t.id, t.dependsOn.length);
    if (!t.dependsOn.length) order.push(t.id);
    for (const id of t.dependsOn) {
      if (!nodes.has(id)) return null;
      const list = successors.get(id) ?? [];
      list.push(t.id);
      successors.set(id, list);
    }
  }
  const first = tasks.reduce((min, t) => {
    const start = t.milestone ? t.dueDate! : t.startDate!;
    return start < min ? start : min;
  }, '9999-12-31');
  const axis = region ? workdayAxis(first, region) : { start: day, end: day, date };
  const ends = new Map<string, number>();
  const durations = new Map<string, number>();
  let finish = -Infinity;
  for (const id of order) {
    const t = nodes.get(id)!;
    const duration = t.milestone ? 1 : Math.max(1, axis.end(t.dueDate!) - axis.start(t.startDate!) + 1);
    durations.set(id, duration);
    let start = t.milestone ? (t.dependsOn.length ? -Infinity : axis.start(t.dueDate!)) : axis.start(t.startDate!);
    for (const prev of t.dependsOn) start = Math.max(start, ends.get(prev)! + 1);
    const end = start + duration - 1;
    ends.set(id, end);
    finish = Math.max(finish, end);
    for (const next of successors.get(id) ?? []) {
      pending.set(next, pending.get(next)! - 1);
      if (!pending.get(next)) order.push(next);
    }
  }
  if (order.length !== tasks.length || (!region && finish > day('9999-12-31'))) return null;
  const finishDate = axis.date(finish);
  if (!finishDate) return null;
  const latest = new Map<string, number>();
  const limits = new Map<string, number>();
  const items = [];
  for (const id of order.reverse()) {
    const t = nodes.get(id)!;
    let last = finish;
    let limit = t.milestone ? axis.end(t.dueDate!) : Infinity;
    for (const next of successors.get(id) ?? []) {
      last = Math.min(last, latest.get(next)! - durations.get(next)!);
      limit = Math.min(limit, limits.get(next)! - durations.get(next)!);
    }
    latest.set(id, last);
    limits.set(id, limit);
    const end = ends.get(id)!;
    items.push({ id, title: t.title, days: durations.get(id)!, end: axis.date(end)!, float: last - end,
      reserve: Number.isFinite(limit) ? limit - end : null, predecessors: t.dependsOn });
  }
  return { finish: finishDate, items: items.reverse() };
}
