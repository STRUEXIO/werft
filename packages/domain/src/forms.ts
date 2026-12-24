/**
 * Conditional form fields (G03, ADR 0092): a field appears only if an earlier selection or tick box has one of
 * the above values, the same invoice in the browser (display) and on the server (obligation, storage, files) –
 * hidden fields are never requested and never saved, and if the controlling field itself is hidden, it is also
 * the dependent (chain).
 */
export interface FieldCondition {
  /** Key of the controlling field (must be in front) */
  key: string;
  /** Selection: Option texts; Ankreuzfeld: 'true' or 'false' */
  values: string[];
}

interface ConditionalField {
  key: string;
  kind: string;
  showIf?: FieldCondition;
}

/** Value of a field as comparison text (Ankreuzfeld without answer = 'false') */
export function conditionValue(kind: string, raw: string | boolean | string[] | undefined): string {
  if (kind === 'check') return raw === true || raw === 'true' ? 'true' : 'false';
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Multiple selection: selected values (ADR 0099) */
const multiValues = (raw: string | boolean | string[] | undefined) => (Array.isArray(raw) ? raw : []);

/** Keys of the visible fields in these responses, in form order */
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
    // Multiple selection: visible as soon as one of the above values is selected
    if (kind === 'multi' ? multiValues(answers[c.key]).some((v) => c.values.includes(v)) : c.values.includes(conditionValue(kind, answers[c.key]))) shown.add(f.key);
  }
  return shown;
}

/** Error in the condition structure (for the test during storage), otherwise zero */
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
