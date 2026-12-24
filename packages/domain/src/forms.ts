/**
 * Bedingte Formularfelder (G03, ADR 0092): ein Feld erscheint nur, wenn ein FRÜHERES Auswahl- oder Ankreuzfeld einen
 * der genannten Werte hat. Dieselbe Rechnung im Browser (Anzeige) und auf dem Server (Pflicht, Speichern, Dateien) –
 * ausgeblendete Felder werden nie verlangt und nie gespeichert. Ist das steuernde Feld selbst ausgeblendet, ist es
 * auch das abhängige (Ketten).
 */
export interface FieldCondition {
  /** Schlüssel des steuernden Feldes (muss vorher stehen) */
  key: string;
  /** Auswahl: Optionstexte; Ankreuzfeld: 'true' bzw. 'false' */
  values: string[];
}

interface ConditionalField {
  key: string;
  kind: string;
  showIf?: FieldCondition;
}

/** Wert eines Feldes als Vergleichstext (Ankreuzfeld ohne Antwort = 'false') */
export function conditionValue(kind: string, raw: string | boolean | string[] | undefined): string {
  if (kind === 'check') return raw === true || raw === 'true' ? 'true' : 'false';
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Mehrfachauswahl: gewählte Werte (ADR 0099) */
const multiValues = (raw: string | boolean | string[] | undefined) => (Array.isArray(raw) ? raw : []);

/** Schlüssel der sichtbaren Felder bei diesen Antworten, in Formularreihenfolge */
export function shownFieldKeys(fields: readonly ConditionalField[], answers: Record<string, string | boolean | string[] | undefined>): Set<string> {
  const shown = new Set<string>();
  const kinds = new Map(fields.map((f) => [f.key, f.kind]));
  for (const f of fields) {
    const c = f.showIf;
    if (!c) {
      shown.add(f.key);
      continue;
    }
    if (!shown.has(c.key)) continue;
    const kind = kinds.get(c.key) ?? 'text';
    // Mehrfachauswahl: sichtbar, sobald einer der genannten Werte gewählt ist
    if (kind === 'multi' ? multiValues(answers[c.key]).some((v) => c.values.includes(v)) : c.values.includes(conditionValue(kind, answers[c.key]))) shown.add(f.key);
  }
  return shown;
}

/** Fehler in der Bedingungsstruktur (für die Prüfung beim Speichern), sonst null */
export function conditionProblem(fields: readonly (ConditionalField & { options?: string[] })[]): string | null {
  const seen = new Map<string, ConditionalField & { options?: string[] }>();
  for (const f of fields) {
    const c = f.showIf;
    if (c) {
      const src = seen.get(c.key);
      if (!src) return `„${f.key}“: Bedingung muss sich auf ein Feld davor beziehen`;
      if (src.kind !== 'choice' && src.kind !== 'multi' && src.kind !== 'check') return `„${f.key}“: Bedingung nur auf Auswahl- oder Ankreuzfelder`;
      if (!c.values.length) return `„${f.key}“: Bedingung ohne Wert`;
      const allowed = src.kind === 'check' ? ['true', 'false'] : (src.options ?? []);
      if (c.values.some((v) => !allowed.includes(v))) return `„${f.key}“: Bedingung nennt einen Wert, den „${src.key}“ nicht hat`;
    }
    seen.set(f.key, f);
  }
  return null;
}
