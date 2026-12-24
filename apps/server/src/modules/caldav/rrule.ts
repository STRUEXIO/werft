import type { Repeat } from '@werft/domain';

/**
 * ADR 0371: Werft repeat rule ↔ iCalendar RRULE (RFC 5545) for CalDAV. Only what both sides can say exactly is
 * translated; everything else stays a single task in the app (null), so a rule Werft cannot express in RRULE is
 * never cleared by an app that did not see it.
 *
 * Werft → RRULE: day, week (+ weekdays), workday (interval 1 → weekly Mon–Fri), month and year (+ month days,
 * „n-th weekday“, last day, first/last workday, months), until (UNTIL) or remaining (COUNT), exceptions (EXDATE,
 * written separately). The basis „after completion“ has no RRULE form – such rules are written like „after due
 * date“; Werft still computes the next task from the completion day when it is ticked off.
 * RRULE → Werft: FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS ±1 with a
 * weekday set, UNTIL, COUNT. Anything else (hours, minutes, BYWEEKNO, BYYEARDAY …) → null.
 */
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const WORKDAYS = 'MO,TU,WE,TH,FR';
const compact = (day: string) => day.replaceAll('-', '');

export function repeatToRrule(r: Repeat | null | undefined): string | null {
  if (!r) return null;
  const parts: string[] = [];
  const interval = r.interval > 1 ? [`INTERVAL=${r.interval}`] : [];
  switch (r.unit) {
    case 'day':
      parts.push('FREQ=DAILY', ...interval);
      break;
    case 'workday':
      if (r.interval !== 1) return null; // „every 2nd workday“ has no RRULE form
      parts.push('FREQ=WEEKLY', `BYDAY=${WORKDAYS}`);
      break;
    case 'week':
      parts.push('FREQ=WEEKLY', ...interval);
      if (r.weekdays?.length) parts.push(`BYDAY=${[...r.weekdays].sort().map((d) => DAYS[d]).join(',')}`);
      break;
    case 'month':
    case 'year': {
      parts.push(r.unit === 'month' ? 'FREQ=MONTHLY' : 'FREQ=YEARLY', ...interval);
      if (r.unit === 'year' && r.months?.length) parts.push(`BYMONTH=${[...r.months].sort((a, b) => a - b).join(',')}`);
      if (r.monthDays?.length) parts.push(`BYMONTHDAY=${[...r.monthDays].sort((a, b) => a - b).join(',')}`);
      else if (r.monthWeek) parts.push(`BYDAY=${r.monthWeek.occurrence === 'last' ? -1 : r.monthWeek.occurrence}${DAYS[r.monthWeek.weekday]}`);
      else if (r.monthEnd === 'last') parts.push('BYMONTHDAY=-1');
      else if (r.monthEnd === 'firstWorkday') parts.push(`BYDAY=${WORKDAYS}`, 'BYSETPOS=1');
      else if (r.monthEnd === 'lastWorkday') parts.push(`BYDAY=${WORKDAYS}`, 'BYSETPOS=-1');
      break;
    }
    default:
      return null;
  }
  if (r.until) parts.push(`UNTIL=${compact(r.until)}`);
  else if (r.remaining) parts.push(`COUNT=${r.remaining}`);
  return parts.join(';');
}

/** Werft exceptions as EXDATE values (dates) */
export const exdatesOf = (r: Repeat | null | undefined): string[] => (r?.exceptions ?? []).map(compact);

const dayOf = (v: string) => {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

export function rruleToRepeat(rrule: string, exdates: string[] = []): Repeat | null {
  const p = new Map<string, string>();
  for (const part of rrule.trim().split(';')) {
    const [k, v] = part.split('=');
    if (k && v !== undefined) p.set(k.toUpperCase(), v.toUpperCase());
  }
  const known = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'UNTIL', 'COUNT', 'WKST']);
  if ([...p.keys()].some((k) => !known.has(k))) return null;
  const interval = p.has('INTERVAL') ? Number(p.get('INTERVAL')) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) return null;
  const end: Partial<Repeat> = {};
  if (p.has('UNTIL')) {
    const d = dayOf(p.get('UNTIL')!);
    if (!d) return null;
    end.until = d;
  } else if (p.has('COUNT')) {
    const n = Number(p.get('COUNT'));
    if (!Number.isInteger(n) || n < 1 || n > 9999) return null;
    end.remaining = n;
  }
  const exceptions = [...new Set(exdates.map(dayOf).filter((d): d is string => !!d))].slice(0, 366);
  const base = { interval, basis: 'due' as const, ...end, ...(exceptions.length ? { exceptions } : {}) };
  const byday = p.get('BYDAY')?.split(',').filter(Boolean) ?? [];
  const plain = (d: string) => DAYS.indexOf(d as (typeof DAYS)[number]);
  const setpos = p.get('BYSETPOS');
  const monthDays = p.get('BYMONTHDAY')?.split(',').map(Number);
  const months = p.get('BYMONTH')?.split(',').map(Number);
  switch (p.get('FREQ')) {
    case 'DAILY':
      if (byday.length || monthDays || months || setpos) return null;
      return { unit: 'day', ...base };
    case 'WEEKLY': {
      if (monthDays || months || setpos) return null;
      const days = byday.map(plain);
      if (days.some((d) => d < 0)) return null;
      if (interval === 1 && days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return { unit: 'workday', ...base };
      return { unit: 'week', ...base, ...(days.length ? { weekdays: [...new Set(days)].sort() } : {}) };
    }
    case 'MONTHLY':
    case 'YEARLY': {
      const unit = p.get('FREQ') === 'MONTHLY' ? ('month' as const) : ('year' as const);
      if (months && (unit === 'month' || months.some((m) => !Number.isInteger(m) || m < 1 || m > 12))) return null;
      const extra: Partial<Repeat> = months ? { months: [...new Set(months)].sort((a, b) => a - b) } : {};
      if (monthDays) {
        if (byday.length || setpos) return null;
        if (monthDays.length === 1 && monthDays[0] === -1) return { unit, ...base, ...extra, monthEnd: 'last' };
        if (monthDays.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) return null;
        return { unit, ...base, ...extra, monthDays: [...new Set(monthDays)].sort((a, b) => a - b) };
      }
      if (setpos) {
        if (byday.join(',') !== WORKDAYS || (setpos !== '1' && setpos !== '-1')) return null;
        return { unit, ...base, ...extra, monthEnd: setpos === '1' ? 'firstWorkday' : 'lastWorkday' };
      }
      if (byday.length === 1) {
        const m = /^([+-]?\d)?([A-Z]{2})$/.exec(byday[0]!);
        const wd = m ? plain(m[2]!) : -1;
        const n = m?.[1] ? Number(m[1]) : NaN;
        if (wd < 0 || !(n === -1 || (n >= 1 && n <= 5))) return null;
        return { unit, ...base, ...extra, monthWeek: { weekday: wd, occurrence: n === -1 ? 'last' : (n as 1 | 2 | 3 | 4 | 5) } };
      }
      if (byday.length) return null;
      return { unit, ...base, ...extra };
    }
    default:
      return null;
  }
}

/** Compare rules as the app sees them (anchor/cursor are Werft's own bookkeeping) */
export const sameRule = (a: Repeat | null | undefined, b: Repeat | null | undefined) => repeatToRrule(a) === repeatToRrule(b) && JSON.stringify(exdatesOf(a)) === JSON.stringify(exdatesOf(b));
