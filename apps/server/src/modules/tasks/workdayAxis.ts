import { holidaysOf, type HolidayRegion } from '@werft/domain';

const day = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 86400000;
const iso = (index: number) => new Date(index * 86400000).toISOString().slice(0, 10);
const last = day('9999-12-31');

/** Project-local working-day coordinates. Count whole weeks in constant time and
 * subtract weekday holidays once per year, even for long, overlapping tasks. */
export function workdayAxis(first: string, region: HolidayRegion) {
  const origin = day(first.slice(0, 4) + '-01-01');
  const excluded: number[] = [];
  let year = Number(first.slice(0, 4));
  function through(value: number) {
    const target = Number(iso(value).slice(0, 4));
    for (; year <= target; year++) {
      const days = new Set(holidaysOf(year, region).map(h => day(h.day)));
      for (const d of [...days].sort((a, b) => a - b)) {
        if (weekday(d) < 5) excluded.push(d);
      }
    }
    let low = 0, high = excluded.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (excluded[mid]! <= value) low = mid + 1;
      else high = mid;
    }
    const length = value - origin + 1;
    let count = Math.floor(length / 7) * 5 - low;
    for (let i = 0; i < length % 7; i++) if (weekday(origin + i) < 5) count++;
    return count;
  }
  function date(index: number) {
    let lo = origin, hi = Math.min(last, origin + index * 2 + 14);
    while (hi < last && through(hi) < index) hi = Math.min(last, hi + 366);
    if (through(hi) < index) return null;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (through(mid) < index) lo = mid + 1;
      else hi = mid;
    }
    return iso(lo);
  }
  return { start: (s: string) => through(day(s) - 1) + 1, end: (s: string) => through(day(s)), date };
}

// Monday = 0. Unix day zero was Thursday.
const weekday = (d: number) => ((d + 3) % 7 + 7) % 7;
