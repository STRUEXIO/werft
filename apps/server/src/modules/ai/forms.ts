import { createFormInput, FORM_FIELD_KINDS, type AiFormDto, type FormField } from '@werft/contracts';
import { badRequest, forbidden } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db } from '../../platform/db/index.js';
import { complete } from './client.js';
import { gate, hostOf, type AiCtx } from './service.js';

const fieldsSchema = createFormInput.shape.fields;

function slug(s: string): string {
  const x = s
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40);
  return x || 'feld';
}

/**
 * ADR 0311: turn the model's answer into fields that pass the normal form check – unknown kinds become text, choices
 * without options become text, keys are made unique, roles at most once, no task mapping, conditions only when valid.
 * Returns null when nothing usable is left.
 */
export function cleanForm(raw: string): Omit<AiFormDto, 'model' | 'host'> | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const used = new Set<string>();
  const roles = new Set<string>();
  const fields: FormField[] = [];
  for (const x of Array.isArray(o.fields) ? o.fields.slice(0, 40) : []) {
    if (!x || typeof x !== 'object') continue;
    const f = x as Record<string, unknown>;
    const label = str(f.label, 200);
    if (!label) continue;
    let kind = (FORM_FIELD_KINDS as readonly string[]).includes(String(f.kind)) ? (String(f.kind) as FormField['kind']) : 'text';
    const options = Array.isArray(f.options) ? [...new Set(f.options.map((v) => str(v, 200)).filter(Boolean))].slice(0, 30) : [];
    if ((kind === 'choice' || kind === 'multi') && !options.length) kind = 'text';
    let key = slug(typeof f.key === 'string' && f.key ? f.key : label);
    for (let i = 2; used.has(key); i++) key = `${slug(label).slice(0, 36)}_${i}`;
    used.add(key);
    const field: FormField = { key, label, kind, required: kind === 'consent' ? true : kind === 'section' ? false : !!f.required };
    const help = str(f.help, 500);
    if (help) field.help = help;
    if (kind === 'choice' || kind === 'multi') field.options = options;
    const role = String(f.role ?? '');
    if (kind !== 'section' && kind !== 'consent' && ['subject', 'name', 'email'].includes(role) && !roles.has(role) && (role !== 'email' || kind === 'email')) {
      field.role = role as FormField['role'];
      roles.add(role);
    }
    if (kind === 'number') {
      if (typeof f.min === 'number' && Number.isFinite(f.min)) field.min = f.min;
      if (typeof f.max === 'number' && Number.isFinite(f.max)) field.max = f.max;
      if (field.min !== undefined && field.max !== undefined && field.min > field.max) delete field.max;
    }
    if (kind === 'section' && f.page === true) field.page = true;
    const si = f.showIf as { key?: unknown; values?: unknown } | undefined;
    if (si && typeof si.key === 'string' && Array.isArray(si.values)) {
      const ref = fields.find((y) => y.key === slug(si.key as string) || y.label === si.key);
      const values = (si.values as unknown[]).map((v) => str(v, 200)).filter((v) => !!v && (ref?.kind === 'check' ? ['ja', 'yes', 'true'].includes(v.toLowerCase()) : !!ref?.options?.includes(v)));
      if (ref && values.length) field.showIf = { key: ref.key, values: ref.kind === 'check' ? ['true'] : values };
    }
    fields.push(field);
  }
  if (!fields.some((x) => x.kind !== 'section')) return null;
  let ok = fieldsSchema.safeParse(fields);
  if (!ok.success) {
    for (const f of fields) delete f.showIf;
    ok = fieldsSchema.safeParse(fields);
  }
  if (!ok.success) return null;
  const email = fields.find((x) => x.role === 'email');
  return {
    title: str(o.title, 200) || 'Formular',
    intro: str(o.intro, 4000),
    confirm: str(o.confirm, 1000),
    fields: ok.data,
    verifyEmail: o.verifyEmail === true && !!email && email.required && !email.showIf,
  };
}

/** ADR 0311: form drafted from a description – only the project lead (who manages forms); sends only the description */
export async function draftForm(ctx: AiCtx, description: string, lang: 'de' | 'en'): Promise<AiFormDto> {
  if (ctx.role !== 'lead') throw forbidden('Formulare verwaltet die Projektleitung.');
  const c = await gate(ctx, 'writing');
  const de = lang === 'de';
  const kinds = 'text (kurzer Text), long (langer Text), email, phone, date, number, choice (eine Auswahl, mit options), multi (mehrere, mit options), check (Häkchen), file (Datei), section (Zwischenüberschrift, page: true für neue Seite), consent (Einwilligung, immer Pflicht)';
  const system = de
    ? `Du entwirfst ein Online-Formular. Antworte nur mit einem JSON-Objekt {"title": "…", "intro": "…", "confirm": "…", "verifyEmail": false, "fields": [{"key": "…", "label": "…", "kind": "…", "required": true|false, "help": "…", "options": ["…"], "role": "subject"|"name"|"email", "showIf": {"key": "…", "values": ["…"]}}]}. Feldarten: ${kinds}. Nur wirklich nötige Fragen (höchstens 25), sinnvolle Reihenfolge, kurze klare Beschriftungen in der Du-Form. role: ein Feld als Betreff (subject), Name (name) und E-Mail (email), je höchstens einmal. showIf nur für Fragen, die von einer früheren Auswahl abhängen. Keine Felder für besonders schützenswerte Daten (Gesundheit, Religion …), wenn sie nicht ausdrücklich verlangt sind. Deutsch.`
    : `You draft an online form. Answer only with a JSON object {"title": "…", "intro": "…", "confirm": "…", "verifyEmail": false, "fields": [{"key": "…", "label": "…", "kind": "…", "required": true|false, "help": "…", "options": ["…"], "role": "subject"|"name"|"email", "showIf": {"key": "…", "values": ["…"]}}]}. Kinds: ${kinds.replace(/\(.*?\)/g, '')}. Only questions really needed (at most 25), sensible order, short clear labels. role: one field each as subject, name and email, at most once. showIf only for questions that depend on an earlier choice. No fields for special categories of data (health, religion …) unless explicitly asked for. English.`;
  const raw = await complete(system, description, 3000, c);
  const form = cleanForm(raw);
  if (!form) throw badRequest('Aus der Antwort der KI ließ sich kein gültiges Formular bauen. Bitte beschreibe es etwas genauer.');
  await audit(db, { action: 'ai.form', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: description.length, fields: form.fields.length } });
  return { ...form, model: c.model, host: hostOf(c) };
}
