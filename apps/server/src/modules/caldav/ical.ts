import { createHash } from 'node:crypto';
import { utcToZoned, zonedToUtc } from '@werft/domain';
import type { Repeat } from '@werft/domain';
import { fold } from '../calendar/ics.js';
import { exdatesOf, repeatToRrule } from './rrule.js';

/**
 * ADR 0370: a Werft task as iCalendar VTODO (RFC 5545) and back. Dates without time are DATE values; a due time is
 * written as UTC (from the zone of the workspace) and gets an alarm at that time. Read back: DATE, UTC, floating and
 * TZID values are turned into day + time of the workspace zone. Werft priorities 1–4 map to the 1–9 scale that Apple
 * Reminders shows as three steps (1–4 high, 5 medium, 6–9 low).
 */

export interface TodoTask {
  id: string;
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string | null;
  dueTime: string | null;
  priority: number | null;
  completedAt: string | null;
  /** ADR 0371: repeat rule – written as RRULE while the task is open and has a due date */
  repeat?: Repeat | null;
  updatedAt: string;
  createdAt: string;
  version: number;
}

export interface TodoOptions {
  uid: string;
  zone: string;
  url: string;
  /** description as text (setting of the access) */
  withDescription: boolean;
  /** project name, shown as category in collection lists */
  category?: string | null;
  /** ADR 0372: first names of the assignees – written as a "👤 …" line above the link line */
  assignees?: string[];
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const compactDay = (day: string) => day.replaceAll('-', '');
const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

const PRIORITY_OUT: Record<number, number> = { 1: 1, 2: 3, 3: 5, 4: 9 };
export const priorityIn = (p: number | null): number | null => (!p || p < 1 ? null : p === 1 ? 1 : p <= 4 ? 2 : p === 5 ? 3 : 4);

/** The link line appended to the description – removed again when the app sends the text back */
/** ADR 0372: assignee line – dashboards (Home Assistant only sees the description) read it, Werft strips it again */
export const ASSIGNEE_MARK = '👤 ';

export function descriptionOut(t: TodoTask, o: TodoOptions): string {
  const text = o.withDescription ? (t.description ?? '').trim() : '';
  const who = o.assignees?.length ? `${ASSIGNEE_MARK}${o.assignees.join(', ')}\n` : '';
  const tail = who + o.url;
  return text ? `${text}\n\n${tail}` : tail;
}

function dueUtc(day: string, time: string, zone: string): Date {
  const pick = (r: ReturnType<typeof zonedToUtc>) => (r.kind === 'ok' ? r.at : r.kind === 'ambiguous' ? r.earlier : null);
  // a wall time inside the spring gap does not exist – take the next hour
  const later = `${String(Math.min(23, Number(time.slice(0, 2)) + 1)).padStart(2, '0')}${time.slice(2)}`;
  return pick(zonedToUtc(day, time, zone)) ?? pick(zonedToUtc(day, later, zone)) ?? new Date(`${day}T${time}:00Z`);
}

export function vtodo(t: TodoTask, o: TodoOptions): string {
  const lines = ['BEGIN:VTODO', `UID:${o.uid}`, `DTSTAMP:${utcStamp(new Date(t.updatedAt))}`, `CREATED:${utcStamp(new Date(t.createdAt))}`, `LAST-MODIFIED:${utcStamp(new Date(t.updatedAt))}`, `SEQUENCE:${t.version}`, `SUMMARY:${esc(t.title)}`];
  lines.push(`DESCRIPTION:${esc(descriptionOut(t, o))}`, `URL:${o.url}`);
  if (o.category) lines.push(`CATEGORIES:${esc(o.category)}`);
  // ADR 0371: a repeat needs DTSTART (RFC 5545) – without a start date it is the due date itself
  const rrule = t.dueDate && !t.completedAt ? repeatToRrule(t.repeat) : null;
  const dueValue = t.dueDate ? (t.dueTime ? `:${utcStamp(dueUtc(t.dueDate, t.dueTime, o.zone))}` : `;VALUE=DATE:${compactDay(t.dueDate)}`) : null;
  if (t.startDate && (!t.dueDate || t.startDate <= t.dueDate)) lines.push(`DTSTART;VALUE=DATE:${compactDay(t.startDate)}`);
  else if (rrule && dueValue) lines.push(`DTSTART${dueValue}`);
  if (dueValue) lines.push(`DUE${dueValue}`);
  if (rrule) {
    lines.push(`RRULE:${rrule}`);
    const ex = exdatesOf(t.repeat);
    if (ex.length && !t.dueTime) lines.push(`EXDATE;VALUE=DATE:${ex.join(',')}`);
  }
  if (t.priority) lines.push(`PRIORITY:${PRIORITY_OUT[t.priority] ?? 0}`);
  if (t.completedAt) lines.push('STATUS:COMPLETED', `COMPLETED:${utcStamp(new Date(t.completedAt))}`, 'PERCENT-COMPLETE:100');
  else lines.push('STATUS:NEEDS-ACTION');
  if (t.dueDate && t.dueTime && !t.completedAt) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(t.title)}`, `TRIGGER;VALUE=DATE-TIME:${utcStamp(dueUtc(t.dueDate, t.dueTime, o.zone))}`, 'END:VALARM');
  }
  lines.push('END:VTODO');
  return lines.join('\r\n');
}

export function calendarObject(t: TodoTask, o: TodoOptions): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Werft//CalDAV//DE', 'CALSCALE:GREGORIAN', vtodo(t, o), 'END:VCALENDAR'];
  return lines.join('\r\n').split('\r\n').map(fold).join('\r\n') + '\r\n';
}

/** ETag: changes exactly when what the app sees changes */
export const etagOf = (ics: string) => `"${createHash('sha256').update(ics).digest('base64url').slice(0, 22)}"`;

/* ---------- reading what an app sends ---------- */

export interface ParsedTodo {
  uid: string | null;
  summary: string | null;
  description: string | null;
  /** due day and time in the zone of the workspace; undefined = not sent */
  due: { day: string; time: string | null } | null;
  start: string | null;
  priority: number | null;
  completed: boolean;
  /** ADR 0371: RRULE value as sent (null = none) and EXDATE values */
  rrule: string | null;
  exdates: string[];
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.length);
}

function parseLine(line: string): Prop | null {
  // name;param=value;param="quoted:value":value
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ':' && !inQuote) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
  const name = (parts.shift() ?? '').toUpperCase();
  const params: Record<string, string> = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

const unesc = (s: string) => s.replace(/\\([nN])/g, '\n').replace(/\\([,;\\])/g, '$1');

/** DATE / DATE-TIME (UTC, floating, TZID) → day + time in `zone` */
export function dateValue(p: Prop, zone: string): { day: string; time: string | null } | null {
  const v = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (d || p.params.VALUE === 'DATE') {
    const m = d ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    return m ? { day: `${m[1]}-${m[2]}-${m[3]}`, time: null } : null;
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!t) return null;
  const [, y, mo, dd, h, mi, s, z] = t;
  if (z) return utcToZoned(new Date(Date.UTC(+y!, +mo! - 1, +dd!, +h!, +mi!, +s!)), zone);
  const day = `${y}-${mo}-${dd}`;
  const time = `${h}:${mi}`;
  const tzid = p.params.TZID;
  if (tzid && tzid !== zone) {
    try {
      const r = zonedToUtc(day, time, tzid);
      if (r.kind === 'ok') return utcToZoned(r.at, zone);
      if (r.kind === 'ambiguous') return utcToZoned(r.earlier, zone);
    } catch {
      /* unknown zone name: keep the wall time */
    }
  }
  return { day, time };
}

/** The first VTODO of a calendar object; null = none */
export function parseTodo(ics: string, zone: string): ParsedTodo | null {
  const lines = unfold(ics);
  const start = lines.findIndex((l) => /^BEGIN:VTODO$/i.test(l.trim()));
  if (start < 0) return null;
  const out: ParsedTodo = { uid: null, summary: null, description: null, due: null, start: null, priority: null, completed: false, rrule: null, exdates: [] };
  let depth = 0;
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trimEnd();
    if (/^BEGIN:/i.test(line)) {
      depth++;
      continue;
    }
    if (/^END:/i.test(line)) {
      if (depth === 0) break;
      depth--;
      continue;
    }
    if (depth > 0) continue; // VALARM and other subcomponents
    const p = parseLine(line);
    if (!p) continue;
    switch (p.name) {
      case 'UID':
        out.uid = p.value.trim().slice(0, 255);
        break;
      case 'SUMMARY':
        out.summary = unesc(p.value).trim();
        break;
      case 'DESCRIPTION':
        out.description = unesc(p.value);
        break;
      case 'DUE':
        out.due = dateValue(p, zone);
        break;
      case 'DTSTART': {
        const v = dateValue(p, zone);
        out.start = v?.day ?? null;
        break;
      }
      case 'PRIORITY':
        out.priority = priorityIn(Number(p.value) || null);
        break;
      case 'STATUS':
        if (p.value.trim().toUpperCase() === 'COMPLETED') out.completed = true;
        break;
      case 'COMPLETED':
        out.completed = true;
        break;
      case 'RRULE':
        out.rrule = p.value.trim().slice(0, 500);
        break;
      case 'EXDATE':
        out.exdates.push(...p.value.split(',').map((v) => v.trim()).filter(Boolean));
        break;
      case 'PERCENT-COMPLETE':
        if (Number(p.value) >= 100) out.completed = true;
        break;
    }
  }
  return out;
}

/** The description the app sent, without the link line Werft appended */
export function descriptionIn(sent: string | null, url: string): string | null {
  if (sent === null) return null;
  let s = sent.replace(/\r\n/g, '\n').trimEnd();
  if (s.endsWith(url)) s = s.slice(0, -url.length).trimEnd();
  // ADR 0372: drop the assignee line Werft wrote above the link
  const lines = s.split('\n');
  if (lines.at(-1)?.startsWith(ASSIGNEE_MARK)) lines.pop();
  s = lines.join('\n').trim();
  return s ? s : null;
}
