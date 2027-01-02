/*
 * F11 (ADR 0289): capacity – pure calculation, no I/O.
 *
 * Availability per person and day = hours of the work pattern for that weekday; 0 on holidays and full absences,
 * half on half-day absences; unknown (null) without a work pattern – unknown is never "free".
 * Planned = task effort distributed evenly over the working days (Mon–Fri, no holiday) between start and due date
 * (without start: the due day), per assignee split (default) or in full; plus assigned shifts.
 * Tasks without due date, without assignees or done are not distributed – they appear as open points.
 */
import { addDays } from './dates.js';

export interface CapacityPerson {
  id: string;
  /** minutes per weekday, index 0 = Monday … 6 = Sunday; null = not known */
  pattern: number[] | null;
  absences: { from: string; to: string; kind: 'full' | 'half' }[];
}
export interface CapacityTask {
  id: string;
  projectId: string;
  minutes: number;
  full: boolean;
  start: string | null;
  due: string | null;
  assignees: string[];
  done: boolean;
}
export interface CapacityShift {
  id: string;
  projectId: string;
  userId: string;
  /** minutes per day (YYYY-MM-DD) */
  perDay: Record<string, number>;
}
export interface CapacityItem {
  kind: 'task' | 'shift';
  id: string;
  projectId: string;
  minutes: number;
}
export interface CapacityDay {
  day: string;
  available: number | null;
  planned: number;
  items: CapacityItem[];
}
export interface CapacityRow {
  personId: string;
  days: CapacityDay[];
  available: number | null;
  planned: number;
  /** available − planned (negative = over-planned); null when availability is not known */
  remaining: number | null;
}
export interface CapacityResult {
  rows: CapacityRow[];
  open: { noDue: string[]; noAssignee: string[] };
}

export const weekdayIndex = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
const isWorkday = (day: string, holiday: (d: string) => boolean) => weekdayIndex(day) < 5 && !holiday(day);

export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Working days a task's effort is spread over */
export function effortDays(task: Pick<CapacityTask, 'start' | 'due'>, holiday: (d: string) => boolean): string[] {
  if (!task.due) return [];
  const from = task.start && task.start <= task.due ? task.start : task.due;
  const work = dayRange(from, task.due).filter((d) => isWorkday(d, holiday));
  return work.length ? work : [task.due];
}

export function availability(person: CapacityPerson, day: string, holiday: (d: string) => boolean): number | null {
  if (!person.pattern) return null;
  if (holiday(day)) return 0;
  const base = person.pattern[weekdayIndex(day)] ?? 0;
  // several entries on one day (own and from the calendar): the full day wins
  const hits = person.absences.filter((x) => x.from <= day && day <= x.to);
  if (!hits.length) return base;
  return hits.some((a) => a.kind === 'full') ? 0 : Math.round(base / 2);
}

export function capacity(input: { from: string; to: string; people: CapacityPerson[]; tasks: CapacityTask[]; shifts: CapacityShift[]; holiday: (d: string) => boolean }): CapacityResult {
  const days = dayRange(input.from, input.to);
  const ids = new Set(input.people.map((p) => p.id));
  const planned = new Map<string, Map<string, CapacityItem[]>>();
  const push = (person: string, day: string, item: CapacityItem) => {
    if (!ids.has(person) || day < input.from || day > input.to || item.minutes <= 0) return;
    const m = planned.get(person) ?? new Map<string, CapacityItem[]>();
    const bucket = m.get(day);
    if (bucket) bucket.push(item);
    else m.set(day, [item]);
    planned.set(person, m);
  };
  const open = { noDue: [] as string[], noAssignee: [] as string[] };
  for (const t of input.tasks) {
    if (t.done || t.minutes <= 0) continue;
    if (!t.due) {
      open.noDue.push(t.id);
      continue;
    }
    if (!t.assignees.length) {
      open.noAssignee.push(t.id);
      continue;
    }
    const spread = effortDays(t, input.holiday);
    const perPerson = t.full ? t.minutes : t.minutes / t.assignees.length;
    const perDay = perPerson / spread.length;
    for (const a of t.assignees) for (const d of spread) push(a, d, { kind: 'task', id: t.id, projectId: t.projectId, minutes: perDay });
  }
  for (const s of input.shifts) for (const [d, m] of Object.entries(s.perDay)) push(s.userId, d, { kind: 'shift', id: s.id, projectId: s.projectId, minutes: m });
  const rows = input.people.map((p): CapacityRow => {
    const ds = days.map((day): CapacityDay => {
      const items = planned.get(p.id)?.get(day) ?? [];
      return { day, available: availability(p, day, input.holiday), planned: Math.round(items.reduce((n, i) => n + i.minutes, 0)), items: items.map((i) => ({ ...i, minutes: Math.round(i.minutes) })) };
    });
    const known = ds.every((d) => d.available !== null);
    const available = known ? ds.reduce((n, d) => n + (d.available ?? 0), 0) : null;
    const plannedSum = ds.reduce((n, d) => n + d.planned, 0);
    return { personId: p.id, days: ds, available, planned: plannedSum, remaining: available === null ? null : available - plannedSum };
  });
  return { rows, open };
}
