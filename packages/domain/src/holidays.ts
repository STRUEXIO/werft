import { addDays } from './dates.js';

/**
 * Feiertagskalender (ADR 0102): gesetzliche Feiertage in Deutschland je Bundesland. Werktage = Montag–Freitag ohne
 * diese Feiertage. „none“ schließt nur Wochenenden aus (und heißt so in der Oberfläche), „DE“ nur bundesweite Tage.
 * Regionale Sonderfälle innerhalb eines Landes (Augsburger Friedensfest, Mariä Himmelfahrt in Teilen Bayerns,
 * Fronleichnam in Teilen Sachsens/Thüringens) sind bewusst nicht enthalten.
 */
export const HOLIDAY_REGIONS = ['none', 'DE', 'DE-BW', 'DE-BY', 'DE-BE', 'DE-BB', 'DE-HB', 'DE-HH', 'DE-HE', 'DE-MV', 'DE-NI', 'DE-NW', 'DE-RP', 'DE-SL', 'DE-SN', 'DE-ST', 'DE-SH', 'DE-TH'] as const;
export type HolidayRegion = (typeof HOLIDAY_REGIONS)[number];
export const DEFAULT_HOLIDAY_REGION: HolidayRegion = 'DE-BW';

export const HOLIDAY_REGION_NAMES: Record<HolidayRegion, string> = {
  none: 'Keine Feiertage (nur Wochenenden)',
  DE: 'Nur bundesweite Feiertage',
  'DE-BW': 'Baden-Württemberg',
  'DE-BY': 'Bayern',
  'DE-BE': 'Berlin',
  'DE-BB': 'Brandenburg',
  'DE-HB': 'Bremen',
  'DE-HH': 'Hamburg',
  'DE-HE': 'Hessen',
  'DE-MV': 'Mecklenburg-Vorpommern',
  'DE-NI': 'Niedersachsen',
  'DE-NW': 'Nordrhein-Westfalen',
  'DE-RP': 'Rheinland-Pfalz',
  'DE-SL': 'Saarland',
  'DE-SN': 'Sachsen',
  'DE-ST': 'Sachsen-Anhalt',
  'DE-SH': 'Schleswig-Holstein',
  'DE-TH': 'Thüringen',
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Ostersonntag (gregorianisch, Algorithmus nach Meeus/Jones/Butcher) */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Buß- und Bettag: Mittwoch vor dem 23. November */
function repentanceDay(year: number) {
  const nov23 = new Date(Date.UTC(year, 10, 23));
  const back = ((nov23.getUTCDay() - 3 + 7) % 7) || 7;
  return addDays(`${year}-11-23`, -back);
}

export interface Holiday {
  day: string;
  name: string;
}

const cache = new Map<string, Holiday[]>();

/** Feiertage eines Jahres für eine Region, nach Datum sortiert */
export function holidaysOf(year: number, region: HolidayRegion): Holiday[] {
  if (region === 'none') return [];
  const key = `${year}:${region}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const e = easterSunday(year);
  const st = region === 'DE' ? '' : region.slice(3);
  const in_ = (...states: string[]) => states.includes(st);
  const list: Holiday[] = [
    { day: `${year}-01-01`, name: 'Neujahr' },
    { day: addDays(e, -2), name: 'Karfreitag' },
    { day: addDays(e, 1), name: 'Ostermontag' },
    { day: `${year}-05-01`, name: 'Tag der Arbeit' },
    { day: addDays(e, 39), name: 'Christi Himmelfahrt' },
    { day: addDays(e, 50), name: 'Pfingstmontag' },
    { day: `${year}-10-03`, name: 'Tag der Deutschen Einheit' },
    { day: `${year}-12-25`, name: '1. Weihnachtstag' },
    { day: `${year}-12-26`, name: '2. Weihnachtstag' },
  ];
  if (in_('BW', 'BY', 'ST')) list.push({ day: `${year}-01-06`, name: 'Heilige Drei Könige' });
  if ((in_('BE') && year >= 2019) || (in_('MV') && year >= 2023)) list.push({ day: `${year}-03-08`, name: 'Internationaler Frauentag' });
  if (in_('BW', 'BY', 'HE', 'NW', 'RP', 'SL')) list.push({ day: addDays(e, 60), name: 'Fronleichnam' });
  if (in_('SL')) list.push({ day: `${year}-08-15`, name: 'Mariä Himmelfahrt' });
  if (in_('TH') && year >= 2019) list.push({ day: `${year}-09-20`, name: 'Weltkindertag' });
  if (in_('BB', 'MV', 'SN', 'ST', 'TH') || (in_('HB', 'HH', 'NI', 'SH') && year >= 2018)) list.push({ day: `${year}-10-31`, name: 'Reformationstag' });
  if (in_('BW', 'BY', 'NW', 'RP', 'SL')) list.push({ day: `${year}-11-01`, name: 'Allerheiligen' });
  if (in_('SN')) list.push({ day: repentanceDay(year), name: 'Buß- und Bettag' });
  list.sort((a, b) => a.day.localeCompare(b.day));
  cache.set(key, list);
  return list;
}

/** Ist dieser Tag in der Region ein gesetzlicher Feiertag? (Wochenenden zählt `addWorkdays` selbst) */
export function holidayCheck(region: HolidayRegion): (day: string) => boolean {
  if (region === 'none') return () => false;
  return (day) => holidaysOf(Number(day.slice(0, 4)), region).some((h) => h.day === day);
}
