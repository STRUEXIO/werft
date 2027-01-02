import { addDays, addMonths, daysBetween, todayIn, type ProjectPhase } from '@werft/domain';
import type { PortfolioRowDto, ProjectCardDto } from '@werft/contracts';
import { locale } from '../../i18n/index.js';

/**
 * Portfolio (P24): pure computational paths for lobby cards and timelines – without React, so that they are
 * testable.
 */

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

// WebKit can render en-CA dates with slashes. Day arithmetic needs ISO calendar dates.
export function activityDay(timestamp: string, zone = localZone): string | null {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? todayIn(zone, date) : null;
}

export type LateReason = 'overdue' | 'milestone' | 'end' | 'health';

/**
 * Overdue tasks, overdue open milestone, overdue end (and not completed) or status “critical”. “at risk” does
 * not count – this is a warning, not a delay.
 */
export function lateReasons(p: Pick<ProjectCardDto, 'overdueTasks' | 'nextMilestone' | 'endDate' | 'phase' | 'health'>, today: string): LateReason[] {
  if (p.phase === 'done') return [];
  const out: LateReason[] = [];
  if (p.overdueTasks > 0) out.push('overdue');
  if (p.nextMilestone && p.nextMilestone.dueDate < today) out.push('milestone');
  if (p.endDate && p.endDate < today) out.push('end');
  if (p.health?.kind === 'critical') out.push('health');
  return out;
}

export const PHASE_ORDER: ProjectPhase[] = ['active', 'planned', 'done'];

export function byPhase<T extends { phase: ProjectPhase }>(items: T[]): { phase: ProjectPhase; items: T[] }[] {
  return PHASE_ORDER.map((phase) => ({ phase, items: items.filter((p) => p.phase === phase) })).filter((g) => g.items.length > 0);
}

export interface LobbyFilter {
  lead: string | null;
  late: boolean;
  /** ADR 0122: Search by name or abbreviation, own team, only favorites */
  q?: string;
  team?: string | null;
  fav?: boolean;
}

export function applyFilter<T extends ProjectCardDto>(items: T[], f: LobbyFilter, today: string): T[] {
  const q = (f.q ?? '').trim().toLocaleLowerCase(locale);
  return items
    .filter(
      (p) =>
        (!f.lead || p.leads.some((l) => l.userId === f.lead)) &&
        (!f.late || lateReasons(p, today).length > 0) &&
        (!q || p.name.toLocaleLowerCase(locale).includes(q) || p.key.toLocaleLowerCase(locale).includes(q)) &&
        (!f.team || (p.teams ?? []).some((x) => x.id === f.team)) &&
        (!f.fav || p.favorite),
    )
    .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite));
}

/** ADR 0122: own teams working in the visible projects (for the filter), by name */
export function teamsOf(items: ProjectCardDto[]): { id: string; name: string }[] {
  const m = new Map<string, string>();
  for (const p of items) for (const x of p.teams ?? []) m.set(x.id, x.name);
  return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** All lines of visible projects (for the filter), by name */
export function leadsOf(items: ProjectCardDto[]): { userId: string; name: string }[] {
  const m = new Map<string, string>();
  for (const p of items) for (const l of p.leads) m.set(l.userId, l.name);
  return [...m].map(([userId, name]) => ({ userId, name })).sort((a, b) => a.name.localeCompare(b.name, locale));
}

/* ---------- Timeline ---------- */

export interface Window {
  from: string;
  to: string;
  days: number;
  months: { day: string; left: number }[];
}

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/** Viewing window: from the previous month from `anchor` (+ shift) over `months` months */
export function windowFor(anchor: string, months: number, offset = 0): Window {
  const from = addMonths(monthStart(anchor), offset - 1);
  const to = addDays(addMonths(from, months), -1);
  const days = daysBetween(from, to) + 1;
  const ms: { day: string; left: number }[] = [];
  for (let i = 0; i < months; i++) {
    const d = addMonths(from, i);
    ms.push({ day: d, left: (daysBetween(from, d) / days) * 100 });
  }
  return { from, to, days, months: ms };
}

/** Position of a day in the window in percent (zero = outside) */
export function pos(w: Window, day: string): number | null {
  const d = daysBetween(w.from, day);
  if (d < 0 || d >= w.days) return null;
  return ((d + 0.5) / w.days) * 100;
}

export interface Bar {
  start: string;
  end: string;
  /** Position in the window in percent; zero = project is completely outside */
  left: number;
  width: number;
  /** Cut off at the edge of the window */
  clipStart: boolean;
  clipEnd: boolean;
  /** derived from task dates instead of planned period */
  derived: boolean;
}

/** Bars: planned period, otherwise span of dates; open end = beginning (one day) */
export function barFor(p: Pick<ProjectCardDto, 'startDate' | 'endDate'>, row: PortfolioRowDto | undefined, w: Window): Bar | null {
  const start = p.startDate ?? row?.first ?? p.endDate ?? null;
  const end = p.endDate ?? row?.last ?? start;
  if (!start || !end) return null;
  const s = start <= end ? start : end;
  const e = start <= end ? end : start;
  if (e < w.from || s > w.to) return { start: s, end: e, left: 0, width: 0, clipStart: false, clipEnd: false, derived: !p.startDate && !p.endDate };
  const cs = s < w.from;
  const ce = e > w.to;
  const a = cs ? 0 : daysBetween(w.from, s);
  const b = ce ? w.days : daysBetween(w.from, e) + 1;
  return { start: s, end: e, left: (a / w.days) * 100, width: Math.max(((b - a) / w.days) * 100, 0.8), clipStart: cs, clipEnd: ce, derived: !p.startDate && !p.endDate };
}

/** dd/mm/()YYYY – short for cards and timeline */
export const shortDay = (d: string, withYear = false) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${withYear ? d.slice(0, 4) : ''}`;

/** ADR 0248: share of the project period that has passed (0…1), null without start and end */
export function timeShare(p: Pick<ProjectCardDto, 'startDate' | 'endDate'>, today: string): number | null {
  if (!p.startDate || !p.endDate || p.endDate <= p.startDate) return null;
  return Math.max(0, Math.min(1, daysBetween(p.startDate, today) / daysBetween(p.startDate, p.endDate)));
}

export type AttentionReason = LateReason | 'budgetDeficit' | 'highRisk' | 'risk' | 'soon' | 'behind';
/**
 * ADR 0248: what in the lobby deserves attention – red: in delay (see lateReasons); amber: status „at risk“, a milestone
 * within seven days, or time running ahead of the work by more than 15 points. Done projects never.
 */
export function attentionOf(p: ProjectCardDto, today: string): { level: 'red' | 'amber'; reasons: AttentionReason[] } | null {
  if (p.phase === 'done' || p.template) return null;
  const urgent: AttentionReason[] = lateReasons(p, today);
  if (p.budgetDeficit) urgent.push('budgetDeficit');
  if (p.highRisk) urgent.push('highRisk');
  if (urgent.length) return { level: 'red', reasons: urgent };
  const out: AttentionReason[] = [];
  if (p.health?.kind === 'at_risk') out.push('risk');
  if (p.nextMilestone && daysBetween(today, p.nextMilestone.dueDate) <= 7) out.push('soon');
  const share = timeShare(p, today), total = p.openTasks + p.doneTasks;
  if (share !== null && total > 0 && share * 100 - (p.doneTasks / total) * 100 > 15) out.push('behind');
  return out.length ? { level: 'amber', reasons: out } : null;
}
