import { LANGUAGES, type Language } from '@werft/contracts';
import { en } from './en.js';
import { currentRequest } from '../request.js';
import { config } from '../../app/config.js';

/**
 * Server texts (ADR 0244). The server's user-facing texts are written in German in the code and serve as message ids
 * (gettext style); `en.ts` maps them to English. Template literals are matched as patterns – the extractor
 * (`tools/i18n-server-extract.mjs`) writes `Höchstens ${n} Punkte` as "Höchstens {0} Punkte" – and captured values
 * are translated too, so `${n === 1 ? 'eine Person' : …}` works without touching the call site.
 * A text without English entry stays German; the test `i18n.test.ts` keeps the catalog complete.
 */
export { LANGUAGES, type Language };

type Pattern = { re: RegExp; names: string[]; target: string; weight: number };
const exact = new Map<string, string>();
const patterns: Pattern[] = [];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const [source, target] of Object.entries(en)) {
  if (!/\{\w+\}/.test(source)) {
    exact.set(source, target);
    continue;
  }
  const names: string[] = [];
  const body = source
    .split(/(\{\w+\})/)
    .map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (!m) return escape(part);
      names.push(m[1]!);
      return '([\\s\\S]+?)';
    })
    .join('');
  // more literal text first: "Höchstens {0} Tags je Projekt." before "Höchstens {0}"
  patterns.push({ re: new RegExp(`^${body}$`), names, target, weight: source.replace(/\{\w+\}/g, '').length });
}
patterns.sort((a, b) => b.weight - a.weight);

/** Translate a finished German text (error messages, field errors) into `lang`; unknown texts stay as they are */
export function translate(text: string, lang: Language, depth = 0): string {
  if (lang === 'de' || !text) return text;
  const hit = exact.get(text);
  if (hit !== undefined) return hit;
  for (const p of patterns) {
    const m = p.re.exec(text);
    if (!m) continue;
    const values: Record<string, string> = {};
    p.names.forEach((n, i) => (values[n] = depth < 3 ? translate(m[i + 1]!, lang, depth + 1) : m[i + 1]!));
    return p.target.replace(/\{(\w+)\}/g, (_, n: string) => values[n] ?? `{${n}}`);
  }
  return text;
}

/** Text with named placeholders (`tr(lang, 'Hallo {name}', { name })`) – for mails, push and generated content */
export function tr(lang: Language, text: string, vars?: Record<string, string | number>): string {
  const raw = lang === 'de' ? text : (en[text] ?? text);
  return vars ? raw.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] === undefined ? `{${k}}` : String(vars[k]))) : raw;
}

/** Marks a German text for the extractor without translating it here (translated later, e.g. at the error edge) */
export const trs = (text: string) => text;

export const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);

/** Best supported language from an Accept-Language header, or null */
export function fromAcceptLanguage(header: string | undefined | null): Language | null {
  if (!header) return null;
  const tags = header
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.find((x) => x.trim().startsWith('q='));
      return { tag: (tag ?? '').toLowerCase().split('-')[0]!, q: q ? Number(q.trim().slice(2)) || 0 : 1 };
    })
    .sort((a, b) => b.q - a.q);
  return tags.map((t) => t.tag).find(isLanguage) ?? null;
}

/** Language of the running request (exports, generated default texts); outside requests the instance default */
export const currentLanguage = (): Language => currentRequest()?.lang ?? config.defaultLanguage;

/** Text in the language of the running request */
export const t = (text: string, vars?: Record<string, string | number>) => tr(currentLanguage(), text, vars);
