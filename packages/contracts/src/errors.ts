/**
 * Einheitlicher Fehlervertrag (Leitlinie, Seite 6):
 * 400 ungültiges Format · 401 nicht angemeldet · 403 fehlendes Recht · 404 nicht gefunden (auch bewusst für
 * fremde Mandanten) · 409 Versions-/Idempotenzkonflikt · 422 fachlich ungültig · 429 Begrenzung.
 */
export const ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'version_conflict',
  'op_conflict',
  'unprocessable',
  'rate_limited',
  'setup_required',
  // P20: Freigabelinks mit Passwort
  'password_required',
  'password_wrong',
  // Briefing AF21: gleicher Dateiname – neue Fassung oder eigene Datei muss ausdrücklich gewählt werden
  'same_name',
  // ADR 0064: aus dem Vorgang ist schon Arbeit entstanden – `current` nennt sie
  'already_derived',
  'transition_blocked',
  'list_status_mapping',
  /** ADR 0072: Uhrzeit fällt in die Zeitumstellung (gibt es nicht / doppelt) */
  'time_gap',
  'time_ambiguous',
  /** ADR 0083: bestätigte Buchung überschneidet sich mit einer anderen (Einheiten/Puffer der Ressource) */
  'resource_conflict',
  /** ADR 0112: abgeleitete Arbeit würde für mehr Personen sichtbar als ihr Anlass (Liste in anderem Bereich) */
  'unsafe_target',
  /** ADR 0112: im Bereich des Anlasses gibt es keine Liste – anlegen (`safeList: true`) oder Bereich wählen */
  'no_safe_list',
  /** ADR 0122: Projekt ist archiviert – nur lesen, Wiederherstellen durch die Leitung */
  'project_archived',
  // 0.131: Vorschau und Ausführung des Verschiebens weichen ab
  'plan_changed',
  // 0.131 (R03): Ableitung würde mehr Personen zeigen als der Anlass
  'wider_audience',
  /** ADR 0317: Rechenaufgabe des Formulars fehlt, ist abgelaufen oder schon benutzt – neu holen und erneut senden */
  'challenge',
  'signed_in',
  /** F10 (ADR 0293): Jira unreachable, refused or unknown issue */
  'jira',
  /** F15 (ADR 0294): AI endpoint unreachable or refused */
  'ai',
  /** ADR 0303: form quota reached */
  'form_full',
  /** ADR 0363: external storage – connect first, sign in again, refused or unreachable */
  'drive_no_account',
  'drive_reauth',
  'drive_no_access',
  'drive_missing',
  'drive_unavailable',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  fieldErrors?: Record<string, string[]>;
  /** Bei 409 version_conflict: der aktuelle Stand, damit der Client den Konflikt zeigen kann */
  current?: unknown;
  requestId?: string;
}
