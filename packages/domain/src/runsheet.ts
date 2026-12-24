/**
 * ADR 0342: run sheet („Minutenregie“) – planned and forecast times. Times are minutes since 0:00 of the sheet's day in
 * its time zone (values above 1440 run past midnight). A row starts when the previous one ends, unless it has a fixed
 * start; a fixed start earlier than the previous end is an overlap. Section rows carry no time.
 */
export interface RunRowLike {
  id: string;
  kind: 'item' | 'section';
  minutes: number;
  fixed: string | null;
}
export interface RunLiveLike {
  currentId: string | null;
  startedAt: string | null;
  log: { rowId: string; at: string }[];
  finishedAt: string | null;
}
export interface RunPlanRow {
  id: string;
  /** planned start/end (null for sections) */
  start: number | null;
  end: number | null;
  /** minutes a fixed start lies before the previous end */
  overlap: number;
  /** live: forecast start of rows still to come, actual start of past and current rows */
  expected: number | null;
  state: 'done' | 'live' | 'later' | null;
}
export interface RunPlan {
  rows: RunPlanRow[];
  start: number;
  end: number;
  /** live: minutes the current item will end late (+) or early (−) against the plan */
  delay: number | null;
  /** live: minutes left in the current item (negative = overrun) */
  remaining: number | null;
  currentId: string | null;
  nextId: string | null;
}

export const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** 13:05 (past midnight from the second day on: „+1“ is left to the caller) */
export function fromMinutes(m: number): string {
  const x = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
}

/** Minutes of an instant relative to 0:00 of `day` (YYYY-MM-DD) in `zone` */
export function minutesOnDay(at: Date | string, day: string, zone: string): number {
  const d = typeof at === 'string' ? new Date(at) : at;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  const days = (Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))) / 86_400_000;
  return days * 1440 + Number(parts.hour) * 60 + Number(parts.minute) + Number(parts.second) / 60;
}

/** YYYY-MM-DD of an instant in `zone` */
export function localDay(at: Date | string, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(typeof at === 'string' ? new Date(at) : at);
}

export function planRunSheet(start: string, rows: readonly RunRowLike[], live?: { state: RunLiveLike | null; day: string; zone: string; now: Date }): RunPlan {
  const out: RunPlanRow[] = [];
  let cursor = toMinutes(start);
  const first = cursor;
  for (const r of rows) {
    if (r.kind === 'section') {
      out.push({ id: r.id, start: null, end: null, overlap: 0, expected: null, state: null });
      continue;
    }
    const fixed = r.fixed ? toMinutes(r.fixed) : null;
    // a fixed time more than 12 h before the previous end belongs to the next day (a night running past midnight)
    let s = fixed ?? cursor;
    while (s < cursor - 720) s += 1440;
    out.push({ id: r.id, start: s, end: s + r.minutes, overlap: Math.max(0, cursor - s), expected: null, state: null });
    cursor = s + r.minutes;
  }
  const plan: RunPlan = { rows: out, start: first, end: cursor, delay: null, remaining: null, currentId: null, nextId: null };
  const st = live?.state;
  if (!st) return plan;
  const items = out.filter((r) => r.start !== null);
  // a rehearsal on another day: times count from the day the run started (not the planned day)
  let day = live.day;
  if (st.log[0] && Math.abs(minutesOnDay(st.log[0].at, day, live.zone) - first) > 18 * 60) day = localDay(st.log[0].at, live.zone);
  const startOf = new Map(st.log.map((x) => [x.rowId, minutesOnDay(x.at, day, live.zone)]));
  const now = minutesOnDay(live.now, day, live.zone);
  const idx = st.currentId ? items.findIndex((r) => r.id === st.currentId) : -1;
  if (st.finishedAt || idx < 0) {
    // finished (or the current row was deleted): everything run is done
    for (const r of items) if (startOf.has(r.id)) (r.state = 'done'), (r.expected = startOf.get(r.id)!);
    return plan;
  }
  items.forEach((r, i) => {
    if (i < idx) (r.state = 'done'), (r.expected = startOf.get(r.id) ?? null);
  });
  const cur = items[idx]!;
  const began = st.startedAt ? minutesOnDay(st.startedAt, day, live.zone) : now;
  const minutes = cur.end! - cur.start!;
  cur.state = 'live';
  cur.expected = began;
  let next = Math.max(began + minutes, now);
  plan.delay = Math.round(next - cur.end!);
  plan.remaining = Math.round(began + minutes - now);
  plan.currentId = cur.id;
  const src = new Map(rows.map((r) => [r.id, r]));
  for (const r of items.slice(idx + 1)) {
    const fixed = src.get(r.id)?.fixed;
    r.state = 'later';
    r.expected = fixed ? Math.max(r.start!, next) : next;
    next = r.expected + (r.end! - r.start!);
    plan.nextId ??= r.id;
  }
  return plan;
}
