import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorBody, ErrorCode } from '@werft/contracts';
import type { z } from 'zod';
import { pgCode } from '../platform/db/index.js';
import { fromAcceptLanguage, isLanguage, tr, translate, trs, type Language } from '../platform/i18n/index.js';
import { config } from './config.js';

/** Fachlicher Fehler mit festem Code; wird von `onError` in den einheitlichen Fehlervertrag übersetzt. */
export class AppError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: ErrorCode,
    message: string,
    public readonly extra: Pick<ErrorBody, 'fieldErrors' | 'current'> = {},
  ) {
    super(message);
  }
}

export const badRequest = (message: string, fieldErrors?: Record<string, string[]>) =>
  new AppError(400, 'bad_request', message, { fieldErrors });
export const unauthorized = () => new AppError(401, 'unauthorized', 'Bitte melde dich an.');
export const forbidden = (message = 'Dafür fehlt dir das Recht.') => new AppError(403, 'forbidden', message);
/** Auch für fremde Mandanten: verrät nicht, ob es den Datensatz gibt */
export const notFound = (message = 'Nicht gefunden.') => new AppError(404, 'not_found', message);
export const versionConflict = (current: unknown) =>
  new AppError(409, 'version_conflict', 'Jemand hat das inzwischen geändert.', { current });
/** Briefing AF21: Datei gleichen Namens vorhanden – `current` ist die vorhandene Datei */
export const sameName = (current: unknown) => new AppError(409, 'same_name', 'Eine Datei mit diesem Namen gibt es hier schon.', { current });
/** ADR 0064: zweite Ableitung aus einem Vorgang – vorhandene Arbeit zeigen statt still zu duplizieren */
export const alreadyDerived = (current: unknown) => new AppError(409, 'already_derived', 'Aus diesem Vorgang ist schon Arbeit entstanden.', { current });
/** ADR 0112: Ableitung in eine offenere Liste als der Anlass */
export const unsafeTarget = () =>
  new AppError(422, 'unsafe_target', 'Diese Liste ist für mehr Personen sichtbar als der Ausgangsinhalt. Wähle eine Liste im selben Bereich.', { fieldErrors: { listId: ['unsicher'] } });
/** ADR 0112: keine Liste im Bereich des Anlasses */
export const noSafeList = () => new AppError(422, 'no_safe_list', 'Im Bereich des Ausgangsinhalts gibt es noch keine Liste. Lege dort eine an.');
/** ADR 0122: archiviertes Projekt – Schreiben erst nach dem Wiederherstellen */
export const projectArchived = () => new AppError(409, 'project_archived', 'Das Projekt ist archiviert. Die Projektleitung kann es wiederherstellen.');
/** Gleiche ID schon vergeben (vom Browser erzeugte IDs) */
export const idTaken = () => new AppError(409, 'op_conflict', 'Diese Kennung ist schon vergeben.');
export const unprocessable = (message: string, fieldErrors?: Record<string, string[]>) =>
  new AppError(422, 'unprocessable', message, { fieldErrors });

/** Eingabe gegen ein Zod-Schema prüfen; Fehler als 400 mit Feldangaben */
export async function parseJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const body = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || '_';
      (fieldErrors[key] ??= []).push(issue.message);
    }
    throw badRequest('Die Eingabe ist ungültig.', fieldErrors);
  }
  return parsed.data;
}

/**
 * ADR 0244: language of a request – the web sends its active language (`x-werft-language`); otherwise the account
 * setting, the browser's Accept-Language and finally the instance default.
 */
export function requestLanguage(c: Context): Language {
  const header = c.req.header('x-werft-language');
  if (isLanguage(header)) return header;
  const user = (c.get as (k: string) => { language?: Language | null } | null | undefined)('user');
  if (user?.language) return user.language;
  return fromAcceptLanguage(c.req.header('accept-language')) ?? config.defaultLanguage;
}

const translateFieldErrors = (fe: Record<string, string[]> | undefined, lang: Language) =>
  fe ? Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, v.map((m) => translate(m, lang))])) : fe;

export function errorResponse(c: Context, err: unknown) {
  if (err instanceof AppError) {
    // ADR 0301: verweigerte Zugriffe angemeldeter Personen ins Audit-Protokoll (zusammengefasst)
    if (err.status === 403) {
      const u = (c as Context<{ Variables: { user?: { id: string } | null } }>).get('user');
      if (u) void import('../platform/audit.js').then((a) => a.auditInBackground(a.auditDenied(u.id, c.req.method, c.req.path))).catch(() => {});
    }
    const lang = requestLanguage(c);
    const body: ErrorBody = { code: err.code, message: translate(err.message, lang), ...err.extra, ...(err.extra.fieldErrors ? { fieldErrors: translateFieldErrors(err.extra.fieldErrors, lang) } : {}) };
    return c.json(body, err.status);
  }
  const requestId = crypto.randomUUID().slice(0, 8);
  const code = pgCode(err);
  // Strukturiert protokollieren, ohne Inhalte der Anfrage (Leitlinie, Seite 10)
  console.error(JSON.stringify({ level: 'error', requestId, method: c.req.method, path: c.req.path, db: code ?? null }), err);
  if (code === '40P01' || code === '40001') {
    const body: ErrorBody = { code: 'version_conflict', message: translate(trs('Gleichzeitige Änderung – bitte noch einmal versuchen.'), requestLanguage(c)), requestId };
    return c.json(body, 409);
  }
  const body: ErrorBody = { code: 'internal', message: tr(requestLanguage(c), 'Interner Fehler (Nr. {id})', { id: requestId }), requestId };
  return c.json(body, 500);
}
