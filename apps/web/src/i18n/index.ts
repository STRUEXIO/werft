import { de } from './de.js';
import deDictionaryUrl from 'virtual:werft-locale-de';
import enDictionaryUrl from 'virtual:werft-locale-en';
import type { CoreKey } from './en.js';
import type { LazyKey } from './enLazy.js';
import { daysBetween, todayIn, weekday } from '@werft/domain';

/**
 * Interface languages. English is the project language (reference dictionary `en.ts`), German ships as a full
 * translation. The active dictionary loads as cacheable data before the first render (`initLanguage`). Source
 * dictionaries remain available synchronously in unit tests and as separately loaded fallback chunks in browsers.
 * Adding a language: see CONTRIBUTING.md › "Adding a translation".
 */
import { LANGUAGES, type Language } from '@werft/contracts';
export { LANGUAGES, type Language };
/** Human-readable names for the language picker – always in their own language */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', de: 'Deutsch' };
/** Fallback when the browser asks for a language Werft does not have */
export const FALLBACK_LANGUAGE: Language = 'en';
const STORAGE_KEY = 'werft.language';

/** Core keys plus those of separately loaded parts (type only – texts arrive with the part, `lazy.ts`) */
export type MessageKey = CoreKey | LazyKey;
const messages: Record<string, string> = import.meta.env.VITEST ? { ...de } : {};
/** Add texts of a separately loaded part */
export function addMessages(m: Record<string, string>) {
  Object.assign(messages, m);
}

/** Get a text; `{name}` is replaced by the values. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const raw = messages[key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : raw;
}

const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);

/** The personally chosen language (account setting, cached in the browser); `null` = follow the browser */
export function storedLanguage(): Language | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLanguage(v) ? v : null;
  } catch {
    return null;
  }
}

/** First browser language Werft supports, else the fallback */
export function browserLanguage(): Language {
  const wanted = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of wanted) {
    const base = tag?.toLowerCase().split(/[-_@.]/)[0];
    if (isLanguage(base)) return base;
  }
  return FALLBACK_LANGUAGE;
}

/**
 * A browser tag Intl can use, or null. Browsers on Linux may pass the system locale through (`en-US@posix`,
 * `de_DE@euro`, `C`); taken as-is, `new Intl.NumberFormat(tag)` throws while modules are evaluated and the app stays
 * blank. So: drop `@…` and `.…` (encoding), `_` → `-`, then let Intl check it.
 */
export function usableTag(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const cleaned = tag.trim().replace(/[@.].*$/, '').replace(/_/g, '-');
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(cleaned)) return null;
  try {
    const [canonical] = Intl.getCanonicalLocales(cleaned);
    if (!canonical) return null;
    new Intl.NumberFormat(canonical);
    return canonical;
  } catch {
    return null;
  }
}

/** Formatting tag: the browser's own variant if it matches the language (en-US vs. en-GB), else a sensible default */
export function localeFrom(tags: readonly (string | null | undefined)[], lang: Language): string {
  for (const tag of tags) {
    const usable = usableTag(tag);
    if (usable && usable.toLowerCase().split('-')[0] === lang && usable.includes('-')) return usable;
  }
  return lang === 'de' ? 'de-DE' : 'en-GB';
}
function localeFor(lang: Language): string {
  return localeFrom(typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language]), lang);
}

/**
 * Active interface language and formatting tag – decided synchronously when this module is evaluated, i.e. before any
 * module that imports it. Module-level formatters (`new Intl.NumberFormat(locale)`) therefore get the right locale.
 * Outside the browser (unit tests) German stays active, so existing tests keep reading German texts.
 */
const inBrowser = typeof window !== 'undefined' && typeof document !== 'undefined' && !import.meta.env?.VITEST;
export const language: Language = inBrowser ? (storedLanguage() ?? browserLanguage()) : 'de';
/** BCP 47 tag for all `Intl`/`toLocale…` calls – never hardcode `'de-DE'` (CONTRIBUTING › Language policy) */
export const locale: string = inBrowser ? localeFor(language) : 'de-DE';

/** Full dictionary (core + separately loaded parts) of a language other than German */
async function dictionaryOf(lang: Language): Promise<Record<string, string>> {
  try {
    const response = await fetch(lang === 'de' ? deDictionaryUrl : enDictionaryUrl);
    if (!response.ok) throw new Error('Dictionary unavailable');
    return await response.json() as Record<string, string>;
  } catch {
    // Cache/network fallback: the source dictionaries stay available as separately loaded chunks.
  }
  switch (lang) {
    case 'de':
      return { ...(await import('./de.js')).de, ...(await import('./deLazy.js')).deLazy };
    case 'en': {
      const [core, lazy] = await Promise.all([import('./en.js'), import('./enLazy.js')]);
      return { ...core.en, ...lazy.enLazy };
    }
  }
}

let overlay: Record<string, string> = {};
/** German texts of separately loaded parts are added later – the active language must keep priority */
export function addLazyMessages(m: Record<string, string>) {
  Object.assign(messages, m, overlay);
}

/** Load the texts of the active language – before the first render (`main.tsx`). */
export async function initLanguage(): Promise<void> {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  try {
    overlay = await dictionaryOf(language);
  } catch {
    // If even fallback chunks are unavailable, preserve any previously loaded texts.
    overlay = {};
  }
  Object.assign(messages, overlay);
}

/**
 * Remember the personal choice (`null` = follow the browser) and reload when it changes the active language.
 * The server keeps the account setting; this only caches it for the next start.
 */
export function applyLanguage(choice: Language | null): void {
  try {
    if (choice) localStorage.setItem(STORAGE_KEY, choice);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the account setting still applies on the next /me */
  }
  const next = choice ?? browserLanguage();
  if (next !== language) location.reload();
}

export const formatDate = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Today as calendar day in the device's time zone */
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
let cached = { day: '', until: 0 };
/** Today as calendar day (P5 measurement: an Intl formatter per row was expensive – cached for 30 s) */
export const today = () => {
  const now = Date.now();
  if (now > cached.until) cached = { day: todayIn(zone), until: now + 30_000 };
  return cached.day;
};

const WEEKDAYS_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
let weekdayCache: { locale: string; names: string[] } | null = null;
/** Short weekday names of the active locale (Sunday first); German without the trailing dot */
function weekdays(): string[] {
  if (language === 'de') return WEEKDAYS_DE;
  if (weekdayCache?.locale !== locale) {
    const f = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
    weekdayCache = { locale, names: [0, 1, 2, 3, 4, 5, 6].map((d) => f.format(new Date(Date.UTC(2023, 0, 1 + d)))) };
  }
  return weekdayCache.names;
}

const shortFormat = new Map<string, Intl.DateTimeFormat>();
/** Day and month without year (`30.10.` / `Oct 30` / `10/30`), optionally with year */
function shortDay(due: string, withYear: boolean): string {
  const [y, m, d] = due.split('-');
  if (language === 'de') return withYear ? `${d}.${m}.${y}` : `${d}.${m}.`;
  const key = `${locale}|${withYear}`;
  let f = shortFormat.get(key);
  if (!f) shortFormat.set(key, (f = new Intl.DateTimeFormat(locale, withYear ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' })));
  return f.format(new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))));
}

/** Due date short and human: today, tomorrow, Fr 30.10., 12.11., 03.02.2027 (German) */
export function formatDue(due: string, now = today()): string {
  const diff = daysBetween(now, due);
  if (diff === 0) return t('due.today');
  if (diff === 1) return t('due.tomorrow');
  if (diff === -1) return t('due.yesterday');
  const y = due.slice(0, 4);
  const short = shortDay(due, false);
  if (diff > 1 && diff <= 6) return `${weekdays()[weekday(due)]} ${short}`;
  return y === now.slice(0, 4) ? short : shortDay(due, true);
}

/** ADR 0370: Fälligkeit mit optionaler Uhrzeit („morgen 14:00“) */
export function formatDueAt(due: string, time: string | null | undefined, now = today()): string {
  return time ? `${formatDue(due, now)} ${time}` : formatDue(due, now);
}

/** Point in time short: just now, 5 min ago, 2 h ago, yesterday 14:03, Fr 30.10. 09:12, 12.11.2025 */
export function formatWhen(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const diff = Math.max(0, now - d.getTime());
  if (diff < 60_000) return t('time.now');
  if (diff < 3_600_000) return t('time.minutes', { n: Math.floor(diff / 60_000) });
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date) => x.toLocaleDateString('en-CA');
  if (day(d) === day(new Date(now))) return diff < 6 * 3_600_000 ? t('time.hours', { n: Math.floor(diff / 3_600_000) }) : time;
  if (day(d) === day(new Date(now - 86_400_000))) return t('time.yesterday', { time });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(locale, sameYear ? { weekday: 'short', day: '2-digit', month: '2-digit' } : { day: '2-digit', month: '2-digit', year: 'numeric' }) + (sameYear ? `, ${time}` : '');
}

/** Point in the future (reminders, P23): today, 18:00 · tomorrow, 08:00 · Mo 02.11., 08:00 */
export function formatAt(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date) => x.toLocaleDateString('en-CA');
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (day(d) === day(now)) return `${t('due.today')}, ${time}`;
  if (day(d) === day(tomorrow)) return `${t('due.tomorrow')}, ${time}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return `${d.toLocaleDateString(locale, sameYear ? { weekday: 'short', day: '2-digit', month: '2-digit' } : { day: '2-digit', month: '2-digit', year: 'numeric' })}, ${time}`;
}

/**
 * Parse a number typed in the active locale: German `1.234,5`, English `1,234.5`; a single separator is a decimal
 * point unless it groups thousands in this locale (`1.234` in German, `1,234` in English). `null` = not a number.
 */
export function parseDecimal(raw: string): number | null {
  let s = raw.replace(/[\s  €']/g, '');
  if (!s) return null;
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    const dec = comma > dot ? ',' : '.';
    s = s.split(dec === ',' ? '.' : ',').join('').replace(dec, '.');
  } else if (comma >= 0 || dot >= 0) {
    const sep = comma >= 0 ? ',' : '.';
    const grouped = (sep === ',' ? /^\d{1,3}(,\d{3})+$/ : /^\d{1,3}(\.\d{3})+$/).test(s);
    const localDecimal = language === 'de' ? ',' : '.';
    if (grouped && sep !== localDecimal) s = s.split(sep).join('');
    else s = s.replace(',', '.');
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return (neg ? -1 : 1) * Number(s);
}

/** Number for an input field in the active locale (no grouping): `1,5` in German, `1.5` in English */
export const decimalText = (n: number, digits?: number) => {
  const s = digits === undefined ? String(n) : n.toFixed(digits);
  return language === 'de' ? s.replace('.', ',') : s;
};
