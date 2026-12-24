import { addDays, daysBetween, weekday } from '@werft/domain';
import type { TaskDto } from '@werft/contracts';

/**
 * Timeline in the project (P26): pure computation paths - windows, bars, shifts, arrows.
 */
export interface GanttWindow {
  from: string;
  to: string;
  days: number;
}

/** Window from Monday of the previous week from `anchor` (+ shift in weeks) over `weeks` weeks */
export function ganttWindow(anchor: string, weeks: number, offsetWeeks = 0): GanttWindow {
  const monday = addDays(anchor, -((weekday(anchor) + 6) % 7));
  const from = addDays(monday, (offsetWeeks - 1) * 7);
  const days = weeks * 7;
  return { from, to: addDays(from, days - 1), days };
}

/** Period of a task: start to deadline; if one is missing, it is a day */
export function spanOf(t: Pick<TaskDto, 'startDate' | 'dueDate'>): { start: string; end: string } | null {
  const start = t.startDate ?? t.dueDate;
  const end = t.dueDate ?? t.startDate;
  if (!start || !end) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

/** Position in the window (in days, beginning included, end exclusive), cut off at the edge */
export function barDays(w: GanttWindow, span: { start: string; end: string }): { left: number; width: number; clipStart: boolean; clipEnd: boolean } | null {
  const a = daysBetween(w.from, span.start);
  const b = daysBetween(w.from, span.end) + 1;
  if (b <= 0 || a >= w.days) return null;
  return { left: Math.max(0, a), width: Math.min(w.days, b) - Math.max(0, a), clipStart: a < 0, clipEnd: b > w.days };
}

/** Move by n days (both days) or just pull the end (never before the beginning) */
export function shifted(t: Pick<TaskDto, 'startDate' | 'dueDate'>, days: number, mode: 'move' | 'end' = 'move'): { startDate: string | null; dueDate: string | null } {
  if (mode === 'end') {
    const end = t.dueDate ?? t.startDate;
    if (!end) return { startDate: t.startDate, dueDate: t.dueDate };
    let due = addDays(end, days);
    if (t.startDate && due < t.startDate) due = t.startDate;
    return { startDate: t.startDate, dueDate: due };
  }
  return { startDate: t.startDate ? addDays(t.startDate, days) : null, dueDate: t.dueDate ? addDays(t.dueDate, days) : null };
}

export interface Arrow {
  from: string;
  to: string;
  /** Successor begins before the predecessor is finished */
  conflict: boolean;
}

/** Arrows between visible tasks (predecessor-end → successor-start) */
export function arrowsOf(tasks: Pick<TaskDto, 'id' | 'dependsOn' | 'startDate' | 'dueDate'>[]): Arrow[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Arrow[] = [];
  for (const t of tasks) {
    const s = spanOf(t);
    for (const id of t.dependsOn) {
      const b = byId.get(id);
      const bs = b && spanOf(b);
      if (!s || !bs) continue;
      out.push({ from: id, to: t.id, conflict: s.start <= bs.end });
    }
  }
  return out;
}

/**
 * Audit F05: predecessors that are not in the visible plan (other time window, no event, filtered) – per
 * visible task, so that the dependency retains its connection (note instead of silent gap).
 */
export function outsideDeps(tasks: Pick<TaskDto, 'id' | 'dependsOn'>[]): Map<string, string[]> {
  const visible = new Set(tasks.map((t) => t.id));
  const out = new Map<string, string[]>();
  for (const t of tasks) {
    const missing = t.dependsOn.filter((id) => !visible.has(id));
    if (missing.length) out.set(t.id, missing);
  }
  return out;
}

export interface Conflicts {
  /** Predecessors who are not yet finished when this task begins */
  before: { id: string; title: string }[];
  /** Successors who start before this task is finished */
  after: { id: string; title: string }[];
}

/**
 * Briefing AF20: Follow a (planned) period – against all known tasks with period. successors are not followed;
 * the conflicts are only named.
 */
export function conflictsOf(task: Pick<TaskDto, 'id' | 'dependsOn'>, span: { start: string; end: string }, all: Pick<TaskDto, 'id' | 'title' | 'dependsOn' | 'startDate' | 'dueDate'>[]): Conflicts {
  const before: Conflicts['before'] = [];
  const after: Conflicts['after'] = [];
  for (const o of all) {
    if (o.id === task.id) continue;
    const s = spanOf(o);
    if (!s) continue;
    if (task.dependsOn.includes(o.id) && span.start <= s.end) before.push({ id: o.id, title: o.title });
    if (o.dependsOn.includes(task.id) && s.start <= span.end) after.push({ id: o.id, title: o.title });
  }
  return { before, after };
}

/** Predecessor and successor of a task (for emphasising when pulling) */
export function relatedOf(id: string, all: Pick<TaskDto, 'id' | 'dependsOn'>[]): Set<string> {
  const me = all.find((x) => x.id === id);
  const out = new Set<string>(me?.dependsOn ?? []);
  for (const o of all) if (o.dependsOn.includes(id)) out.add(o.id);
  return out;
}
