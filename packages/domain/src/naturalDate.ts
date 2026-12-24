import { addDays, isPlausibleDay } from './dates.js';

/**
 * 0.313 (Macro analysis 7): natural date input without a model or network – German and English.
 *
 * Rules (fixed, so people can rely on them):
 * - weeks run Monday–Sunday; a plain weekday („Freitag“) is the next one after today (on a Friday: in a week)
 * - „nächsten Freitag“ / „next friday“ is the Friday of next week
 * - „nächste Woche“ is next Monday (like the quick pick), „Ende Woche“ this week's Friday (at the weekend: next)
 * - a day and month without a year is this year – next year if it lies more than a month in the past
 * - „nächster Werktag“ skips Saturday, Sunday and – when the caller passes the workspace's holiday calendar – holidays
 */
const WEEKDAYS: [number, string[]][] = [
  [1, ['mo', 'mon', 'montag', 'monday']],
  [2, ['di', 'die', 'tue', 'tues', 'dienstag', 'tuesday']],
  [3, ['mi', 'mit', 'wed', 'mittwoch', 'wednesday']],
  [4, ['do', 'don', 'thu', 'thur', 'thurs', 'donnerstag', 'thursday']],
  [5, ['fr', 'fre', 'fri', 'freitag', 'friday']],
  [6, ['sa', 'sam', 'sat', 'samstag', 'sonnabend', 'saturday']],
  [0, ['so', 'son', 'sun', 'sonntag', 'sunday']],
];
const MONTHS: [number, string[]][] = [
  [1, ['jan', 'januar', 'jänner', 'january']],
  [2, ['feb', 'februar', 'february']],
  [3, ['mär', 'mar', 'märz', 'maerz', 'march']],
  [4, ['apr', 'april']],
  [5, ['mai', 'may']],
  [6, ['jun', 'juni', 'june']],
  [7, ['jul', 'juli', 'july']],
  [8, ['aug', 'august']],
  [9, ['sep', 'sept', 'september']],
  [10, ['okt', 'oct', 'oktober', 'october']],
  [11, ['nov', 'november']],
  [12, ['dez', 'dec', 'dezember', 'december']],
];
const weekdayOf = (w: string) => WEEKDAYS.find(([, names]) => names.includes(w))?.[0];
const monthOf = (w: string) => MONTHS.find(([, names]) => names.includes(w))?.[0];
const dow = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const pad = (n: number) => String(n).padStart(2, '0');
const NUMBERS: Record<string, number> = { ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, one: 1, a: 1, an: 1, zwei: 2, two: 2, drei: 3, three: 3, vier: 4, four: 4, fünf: 5, five: 5, sechs: 6, six: 6, sieben: 7, seven: 7, acht: 8, eight: 8, neun: 9, nine: 9, zehn: 10, ten: 10, zwölf: 12, twelve: 12 };

function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last)));
  return t.toISOString().slice(0, 10);
}

/** Day and month without a year: this year, or next year if that is more than a month ago */
function withYear(month: number, day: number, today: string, year?: number): string | null {
  const y0 = Number(today.slice(0, 4));
  if (year !== undefined) {
    const y = year < 100 ? 2000 + year : year;
    const s = `${y}-${pad(month)}-${pad(day)}`;
    return isPlausibleDay(s) ? s : null;
  }
  const s = `${y0}-${pad(month)}-${pad(day)}`;
  if (!isPlausibleDay(s)) return null;
  return s < addMonths(today, -1) ? `${y0 + 1}-${pad(month)}-${pad(day)}` : s;
}

export function parseNaturalDay(input: string, today: string, isHoliday: (day: string) => boolean = () => false): string | null {
  const s = input.trim().toLowerCase().replace(/[,]+/g, ' ').replace(/\s+/g, ' ').replace(/^(bis|am|zum|ab|by|on|until|due)\s+/, '');
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isPlausibleDay(s) ? s : null;
  switch (s) {
    case 'heute': case 'today': case 'tdy': return today;
    case 'morgen': case 'tomorrow': case 'tmr': return addDays(today, 1);
    case 'übermorgen': case 'uebermorgen': case 'day after tomorrow': return addDays(today, 2);
    case 'nächste woche': case 'naechste woche': case 'next week': return addDays(today, ((8 - dow(today)) % 7) || 7);
    case 'ende woche': case 'ende der woche': case 'wochenende': case 'end of week': case 'end of the week': {
      const w = dow(today);
      return addDays(today, w === 6 ? 6 : w === 0 ? 5 : 5 - w);
    }
    case 'ende monat': case 'ende des monats': case 'monatsende': case 'end of month': case 'end of the month': {
      const [y, m] = today.split('-').map(Number) as [number, number];
      return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    }
    case 'nächster werktag': case 'naechster werktag': case 'werktag': case 'next workday': case 'next business day': {
      let d = addDays(today, 1);
      for (let i = 0; i < 60 && (dow(d) === 0 || dow(d) === 6 || isHoliday(d)); i++) d = addDays(d, 1);
      return d;
    }
  }
  // weekdays: „fr“, „freitag“, „nächsten freitag“, „next friday“, „kommenden fr“
  const wd = /^(?:(nächsten|nächste|nächster|naechsten|next|kommenden|kommende|diesen|this)\s+)?([a-zäöü]+)\.?$/.exec(s);
  if (wd) {
    const target = weekdayOf(wd[2]!);
    if (target !== undefined) {
      const w = dow(today);
      const ahead = ((target - w + 7) % 7) || 7;
      const prefix = wd[1] ?? '';
      if (/^(nächst|naechst|next)/.test(prefix)) {
        // the weekday in next week (Monday-based)
        const nextMonday = addDays(today, ((8 - w) % 7) || 7);
        return addDays(nextMonday, (target + 6) % 7);
      }
      return addDays(today, ahead);
    }
  }
  // „in 3 tagen“, „in einer woche“, „in 2 weeks“, „in 1 monat“
  const rel = /^in\s+(\d{1,3}|[a-zäöü]+)\s+(tag|tage|tagen|day|days|woche|wochen|week|weeks|monat|monate|monaten|month|months)$/.exec(s);
  if (rel) {
    const n = /^\d+$/.test(rel[1]!) ? Number(rel[1]) : NUMBERS[rel[1]!];
    if (n === undefined) return null;
    const unit = rel[2]!;
    if (/^(tag|day)/.test(unit)) return addDays(today, n);
    if (/^(woche|week)/.test(unit)) return addDays(today, 7 * n);
    return addMonths(today, n);
  }
  // „5.3.“, „5.3.27“, „05.03.2027“
  const dm = /^(\d{1,2})\.(\d{1,2})\.?(\d{2}|\d{4})?$/.exec(s);
  if (dm) return withYear(Number(dm[2]), Number(dm[1]), today, dm[3] ? Number(dm[3]) : undefined);
  // „5. märz“, „5 march 2027“
  const dmn = /^(\d{1,2})\.?\s+([a-zäöü]+)\.?(?:\s+(\d{4}))?$/.exec(s);
  if (dmn) {
    const m = monthOf(dmn[2]!);
    if (m) return withYear(m, Number(dmn[1]), today, dmn[3] ? Number(dmn[3]) : undefined);
  }
  // „march 5“, „mar 5 2027“
  const mnd = /^([a-zäöü]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/.exec(s);
  if (mnd) {
    const m = monthOf(mnd[1]!);
    if (m) return withYear(m, Number(mnd[2]), today, mnd[3] ? Number(mnd[3]) : undefined);
  }
  return null;
}

/**
 * 0.313: a due date at the end of a new task's title – „Bericht schreiben bis Freitag“, „Anruf Bank am 5.3.“,
 * „Angebot @nächsten Montag“, „Folien morgen“. Recognised only
 * - after a marker word (bis, am, zum, by, due, on, until, fällig),
 * - after „@“, or
 * - as a bare „heute/morgen/übermorgen/today/tomorrow“ or a date with a final dot („24.12.“) or ISO date,
 * so „Kapitel 3.4 lesen“ or „Freitagsrunde“ stay plain titles. The caller always shows the result before creating.
 */
const MARKER = /^(bis|am|zum|by|due|on|until|fällig|faellig)$/i;
const BARE = /^(heute|morgen|übermorgen|uebermorgen|today|tomorrow|\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})?|\d{4}-\d{2}-\d{2})$/i;
export function splitDueSuffix(title: string, today: string, isHoliday?: (day: string) => boolean): { title: string; dueDate: string; phrase: string } | null {
  const words = title.trim().split(/\s+/);
  for (let k = Math.min(5, words.length - 1); k >= 1; k--) {
    const tail = words.slice(-k);
    let rest = words.slice(0, -k);
    let phrase: string | null = null;
    if (tail[0]!.startsWith('@') && tail[0]!.length > 1) phrase = [tail[0]!.slice(1), ...tail.slice(1)].join(' ');
    else if (rest.length > 1 && MARKER.test(rest[rest.length - 1]!)) {
      phrase = tail.join(' ');
      rest = rest.slice(0, -1);
    } else if (BARE.test(tail.join(' '))) phrase = tail.join(' ');
    if (!phrase) continue;
    const day = parseNaturalDay(phrase, today, isHoliday);
    const clean = rest.join(' ').replace(/[\s,;:–-]+$/, '');
    if (day && clean) return { title: clean, dueDate: day, phrase: words.slice(rest.length).join(' ') };
  }
  return null;
}
