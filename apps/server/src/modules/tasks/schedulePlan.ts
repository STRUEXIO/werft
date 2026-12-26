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
export function planSchedule(tasks: ScheduledTask[], changed: { taskId: string; dueDate: string; startDate?: string }, canMove: (id: string) => boolean) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (!byId.has(changed.taskId) || !canMove(changed.taskId)) throw new Error('Task is unavailable');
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
        const candidate = day(predecessorDate) + 1;
        return latest === null ? candidate : Math.max(latest, candidate);
      }, null);
      const own = planned.get(id);
      const boundary = plannedStart.get(id) ?? own;
      if (required !== null && (!boundary || day(boundary) < required)) {
        if (task.fixed || !canMove(id) || !own) unresolved.add(id);
        else if (plannedStart.get(id)) {
          const shift = required - day(boundary!);
          plannedStart.set(id, date(day(plannedStart.get(id)!) + shift));
          planned.set(id, date(day(own) + shift));
        } else planned.set(id, date(required));
      }
      if (task.dependsOn.some(predecessorId => !byId.has(predecessorId))) unresolved.add(id);
    }
    visiting.delete(id);
    done.add(id);
  };
  for (const id of affected) visit(id);
  const moves = tasks.flatMap(task => {
    const to = planned.get(task.id);
    if (!affected.has(task.id) || !to || !canMove(task.id) || (to === task.dueDate && plannedStart.get(task.id) === task.startDate)) return [];
    const startTo = plannedStart.get(task.id);
    return [{ taskId: task.id, from: task.dueDate, to, ...(startTo && startTo !== task.startDate ? { startFrom: task.startDate, startTo } : {}) }];
  });
  const resultTasks = tasks.map(task => ({ ...task, startDate: plannedStart.get(task.id) ?? null, dueDate: planned.get(task.id) ?? null }));
  const conflicts = scheduleConflicts(resultTasks).filter(conflict => affected.has(conflict.taskId));
  return { moves, conflicts, unresolved: [...unresolved], affectedTaskIds: [...affected] };
}
