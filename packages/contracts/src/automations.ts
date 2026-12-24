import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Automationen (Entwicklerbericht G02, ADR 0066): Regeln in einem Satz – Auslöser, Bedingungen, Aktionen –, zuerst als
 * acht geprüfte Rezepte auf EINER Engine. Ausgeführt auf dem Server über dauerhafte Aufträge, mit derselben
 * Rechteprüfung wie Menschen, einmaliger Wirkung und begrenzter Kettenlänge. Nie Abnahmen, Einladungen, Links oder
 * externe Mails.
 */
export const RECIPE_KEYS = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'A11', 'A12', 'A13', 'A14'] as const;
export type RecipeKey = (typeof RECIPE_KEYS)[number];

export const TRIGGERS = ['intake.received', 'manual.project', 'task.unblocked', 'file.version', 'approval.changes', 'manual.task', 'time.anchor', 'task.milestoneDone', 'time.intake', 'time.due', 'budget.commitment', 'time.waiting', 'task.status', 'task.assigned', 'task.completed', 'task.reopened',
  // ADR 0377: weitere Auslöser eigener Regeln
  'task.created', 'task.statusLeft', 'task.labeled', 'task.unlabeled', 'task.dueChanged', 'task.checklistDone', 'task.fieldChanged', 'time.taskDue'] as const;
export type TriggerKind = (typeof TRIGGERS)[number];

export const RECIPE_TRIGGER: Record<RecipeKey, TriggerKind> = {
  A01: 'intake.received',
  A02: 'time.intake',
  A03: 'manual.project',
  A04: 'task.unblocked',
  A05: 'file.version',
  A06: 'approval.changes',
  A07: 'manual.task',
  A08: 'time.anchor',
  A09: 'intake.received',
  A10: 'task.milestoneDone',
  A11: 'budget.commitment',
  A12: 'time.waiting',
  A13: 'time.due',
  A14: 'task.status',
};

/** ADR 0127: Der Auslöser einer eigenen Regel (A14) steht in ihren Einstellungen; alle anderen Rezepte haben einen festen. */
export function triggerOf(recipe: RecipeKey, params: unknown): TriggerKind {
  if (recipe === 'A14') {
    const kind = (params as { when?: { kind?: string } } | null)?.when?.kind;
    return (kind && WHEN_TRIGGER[kind as A14When]) || 'task.status';
  }
  return RECIPE_TRIGGER[recipe];
}

/**
 * ADR 0377: Woher eine neue Aufgabe kommt – der Auslöser „Aufgabe wird angelegt“ greift nur für die angehakten Herkünfte.
 * manual: Liste, Board, Schnelleingabe, Unteraufgabe, nächster Schritt · content: aus Notiz, Kommentar, Gespräch, Chat,
 * Entscheidung, Termin, Datei, Prüfung, Ziel, Freigabe · ai: KI-Vorschläge · intake: Eingang und Formulare ·
 * recurrence: wiederkehrende Aufgabe · template: Vorlage oder Vorlagenpaket · import: Datei-/Werkzeugimport ·
 * api: API- oder MCP-Zugang · rule: eine andere Regel
 */
export const TASK_ORIGINS = ['manual', 'content', 'ai', 'intake', 'recurrence', 'template', 'import', 'api', 'rule'] as const;
export type TaskOrigin = (typeof TASK_ORIGINS)[number];
export const DEFAULT_TASK_ORIGINS: TaskOrigin[] = ['manual', 'content', 'ai', 'intake', 'api'];

/** ADR 0377: Auslöser einer eigenen Regel (A14) */
export const A14_WHEN = ['created', 'status', 'statusLeft', 'assigned', 'completed', 'reopened', 'labeled', 'unlabeled', 'dueChanged', 'dueReached', 'checklistDone', 'unblocked', 'fieldChanged'] as const;
export type A14When = (typeof A14_WHEN)[number];
export const WHEN_TRIGGER: Record<A14When, TriggerKind> = {
  created: 'task.created',
  status: 'task.status',
  statusLeft: 'task.statusLeft',
  assigned: 'task.assigned',
  completed: 'task.completed',
  reopened: 'task.reopened',
  labeled: 'task.labeled',
  unlabeled: 'task.unlabeled',
  dueChanged: 'task.dueChanged',
  dueReached: 'time.taskDue',
  checklistDone: 'task.checklistDone',
  unblocked: 'task.unblocked',
  fieldChanged: 'task.fieldChanged',
};

/** Zeitregeln: laufen über den täglichen Abgleich, nicht über Anlässe */
export const TIME_TRIGGERS: readonly TriggerKind[] = ['time.anchor', 'time.intake', 'time.due', 'time.waiting', 'time.taskDue'];

const workdays = z.number().int().min(0).max(60);
const checklist = z.array(z.string().trim().min(1).max(500)).max(30);
const label = z.string().trim().min(1).max(60);
const title = z.string().trim().min(1).max(300);
/** Wer die erzeugte Arbeit bekommt: niemand, eine Person, die auslösende Person oder die Rolle aus der Vorlage */
const assignTo = z.union([z.object({ kind: z.literal('none') }), z.object({ kind: z.literal('person'), userId: z.string().min(1).max(100) }), z.object({ kind: z.literal('actor') }), z.object({ kind: z.literal('role'), roleKey: z.string().min(1).max(40) })]);
export type AssignTo = z.infer<typeof assignTo>;

export const recipeParams = {
  /** A01 Anfrage sortieren: Eingang → Bereich/Zuständige setzen, wenn Formular/Quelle/Antwort passen */
  A01: z.object({
    source: z.enum(['any', 'form', 'mail']).default('any'),
    formId: uuidSchema.nullable().default(null),
    field: z.string().max(40).nullable().default(null),
    equals: z.string().trim().max(200).nullable().default(null),
    subjectContains: z.string().trim().max(200).nullable().default(null),
    areaId: uuidSchema.nullable().default(null),
    assigneeId: z.string().max(100).nullable().default(null),
  }),
  /**
   * A02 Erste Reaktion: ein Vorgang steht seit N Werktagen unbearbeitet im Eingang („Neu“) → EINMAL erinnern – die
   * Zuständigen, sonst die gewählte Person/Rolle, sonst die Projektleitung. In Klärung, zugeordnet, abgeschlossen oder
   * Spam: nie.
   */
  A02: z.object({ workdays: z.number().int().min(1).max(20).default(2), fallback: assignTo.default({ kind: 'none' }) }),
  /** A03 Paket per Knopf (z. B. „Durchführung vorbereiten“): eine Aufgabe mit Checkliste */
  A03: z.object({ label, title, checklist, listId: uuidSchema.nullable().default(null), assignTo: assignTo.default({ kind: 'none' }), dueInWorkdays: workdays.nullable().default(null), once: z.boolean().default(true) }),
  /** A04 Bereit zur Arbeit: alle Vorgänger erledigt → Status/Etikett setzen (Hinweis gibt es schon) */
  A04: z.object({ statusId: uuidSchema.nullable().default(null), labelId: uuidSchema.nullable().default(null) }).refine((x) => x.statusId || x.labelId, 'Status oder Etikett wählen'),
  /** A05 Entwurf prüfen: neue Dateifassung → Prüfaufgabe genau für diese Fassung */
  A05: z.object({ folderId: uuidSchema.nullable().default(null), assignTo: assignTo.default({ kind: 'none' }), dueInWorkdays: workdays.nullable().default(2), listId: uuidSchema.nullable().default(null) }),
  /** A06 Änderung angefragt: Abnahme „Änderungen“ → Nacharbeit vorbereiten und rückverknüpfen */
  A06: z.object({ assignTo: z.enum(['requester', 'none']).default('requester'), dueInWorkdays: workdays.nullable().default(2), listId: uuidSchema.nullable().default(null) }),
  /** A07 Übergabe vorbereiten (Knopf an der Aufgabe): Angaben prüfen, Übergabe-Notiz und Folgeschritt */
  A07: z.object({
    label,
    require: z.array(z.enum(['assignee', 'due', 'description'])).max(3).default(['assignee', 'description']),
    note: z.boolean().default(true),
    followUpTitle: z.string().trim().min(1).max(300).default('Übernahme: {title}'),
    followUpAssignTo: assignTo.default({ kind: 'none' }),
  }),
  /** A08 Vor Stichtag erinnern: N Werktage vorher offene Vorbereitung bündeln – je Person und Anlass einmal */
  A08: z.object({ anchor: z.union([z.literal('milestones'), z.string().regex(/^anchor:[a-z0-9_-]{1,40}$/)]).default('milestones'), workdays: z.number().int().min(1).max(20).default(3) }),
  /** A10 Nachbereitung: Meilenstein erledigt → Auswertungspaket (Frist ab heute, nie alte Fristen) */
  /**
   * A13 Frist überschritten (Ergänzungsbericht: „Erinnerung/Eskalation nach Regel; keine automatische Zustimmung“):
   * offene Abnahme bzw. Entscheidungsanfrage nach ihrer Frist → die angefragte/verantwortliche Person EINMAL erinnern;
   * nach weiteren N Werktagen EINMAL die anfragende Person bzw. die Projektleitung informieren. Entschieden wird nie.
   */
  A13: z.object({
    kinds: z.array(z.enum(['approval', 'decision'])).min(1).max(2).default(['approval', 'decision']),
    escalateAfter: z.number().int().min(1).max(20).nullable().default(3),
    escalateTo: z.enum(['requester', 'leads']).default('requester'),
  }),
  /**
   * A09 Helfer einsetzen (ADR 0100): Einreichung eines bestimmten Formulars (mit Bestätigung erst nach dem Klick) →
   * Einsatzaufgabe an die benannte Person/Rolle, verknüpft mit dem Vorgang. Nie Einladung oder Rollenaufwertung.
   */
  A09: z.object({
    formId: uuidSchema,
    field: z.string().max(40).nullable().default(null),
    equals: z.string().trim().max(200).nullable().default(null),
    title: title.default('Einsatz einplanen: {name}'),
    checklist: checklist.default(['Mit der Person abstimmen', 'Einsatz eintragen', 'Bestätigung über die Statusseite senden']),
    assignTo: assignTo.default({ kind: 'none' }),
    dueInWorkdays: workdays.nullable().default(2),
    listId: uuidSchema.nullable().default(null),
  }),
  /**
   * A11 Budget prüfen (ADR 0100): neue oder erhöhte Kostenzusage ab Schwelle bzw. über dem Plan der Position →
   * Prüfung bei Verantwortlicher/Person/Leitung anfordern (Hinweis). Nie zahlen, stornieren oder freigeben.
   */
  A11: z
    .object({ minCents: z.number().int().min(0).max(100_000_000_00).nullable().default(100_000), overPlan: z.boolean().default(true), notify: assignTo.default({ kind: 'none' }) })
    .refine((x) => x.minCents !== null || x.overPlan, 'Schwelle oder „über Plan“ wählen'),
  /**
   * A12 Service weitergeben (ADR 0100): Vorgang „In Klärung“ wartet seit N Werktagen auf Antwort von außen (letzte
   * Nachricht war unsere) → Zuständige bzw. Person/Rolle/Leitung EINMAL fragen und einen Nachfass-Entwurf als interne
   * Notiz ablegen. Gesendet wird nichts.
   */
  A12: z.object({
    workdays: z.number().int().min(1).max(30).default(5),
    fallback: assignTo.default({ kind: 'none' }),
    draft: z.string().trim().max(2000).default('Guten Tag,\n\nwir wollten kurz nachhaken: Haben Sie unsere letzte Nachricht zu „{subject}“ erhalten? Für eine kurze Rückmeldung wären wir dankbar.\n\nViele Grüße'),
  }),
  /**
   * A14 Eigene Regel (ADR 0127, Nachprüfung 0.111 U01): Auslöser (Aufgabe kommt in eine Spalte / jemand wird zuständig),
   * Bedingungen über stabile IDs (Liste, Bereich, Etikett, nur offene) und bis zu drei Aktionen (zuständig machen, Fälligkeit
   * setzen, Etikett, Hinweis, nächster Schritt, Spaltenwechsel mit erhaltenem Abschluss). Keine Abnahmen, Buchungen oder externen Nachrichten.
   */
  A14: z.object({
    when: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('completed') }),
      z.object({ kind: z.literal('reopened') }),
      z.object({ kind: z.literal('status'), statusId: uuidSchema }),
      z.object({ kind: z.literal('assigned'), userId: z.string().min(1).max(100).nullable().default(null) }),
      // ADR 0377
      z.object({ kind: z.literal('created'), from: z.array(z.enum(TASK_ORIGINS)).min(1).max(TASK_ORIGINS.length).default(DEFAULT_TASK_ORIGINS) }),
      z.object({ kind: z.literal('statusLeft'), statusId: uuidSchema }),
      z.object({ kind: z.literal('labeled'), labelId: uuidSchema.nullable().default(null) }),
      z.object({ kind: z.literal('unlabeled'), labelId: uuidSchema.nullable().default(null) }),
      z.object({ kind: z.literal('dueChanged'), change: z.enum(['any', 'set', 'changed', 'removed']).default('any') }),
      /** Tage relativ zur Fälligkeit: −3 = drei Tage vorher, 0 = am Tag, 1 = einen Tag danach (überfällig) */
      z.object({ kind: z.literal('dueReached'), offsetDays: z.number().int().min(-30).max(30).default(0) }),
      z.object({ kind: z.literal('checklistDone') }),
      z.object({ kind: z.literal('unblocked') }),
      z.object({ kind: z.literal('fieldChanged'), fieldId: uuidSchema }),
    ]),
    if: z.object({ listId: uuidSchema.nullable().default(null), areaId: uuidSchema.nullable().default(null), labelId: uuidSchema.nullable().default(null), openOnly: z.boolean().default(true) }).default({ listId: null, areaId: null, labelId: null, openOnly: true }),
    then: z
      .array(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('status'), statusId: uuidSchema }),
          // 0.292 (ADR 0299): Spalte nach Art statt nach ID – die Abschluss- bzw. erste offene Spalte der Liste der Aufgabe, wie immer sie heißt
          z.object({ kind: z.literal('column'), role: z.enum(['done', 'open']) }),
          z.object({ kind: z.literal('assign'), to: assignTo }),
          z.object({ kind: z.literal('due'), inWorkdays: workdays, onlyIfEmpty: z.boolean().default(true) }),
          z.object({ kind: z.literal('label'), labelId: uuidSchema }),
          z.object({ kind: z.literal('notify'), to: z.union([z.object({ kind: z.literal('assignees') }), assignTo]), text: z.string().trim().min(1).max(200) }),
          z.object({ kind: z.literal('nextStep'), title: title, assignTo: assignTo.default({ kind: 'none' }), dueInWorkdays: workdays.nullable().default(null) }),
        ]),
      )
      .min(1)
      .max(3),
  }),
  A10: z.object({ title: title.default('Auswertung: {title}'), checklist: checklist.default(['Ergebnisse festhalten', 'Rückmeldungen sammeln', 'Lessons learned teilen']), assignTo: assignTo.default({ kind: 'actor' }), dueInWorkdays: workdays.nullable().default(5), listId: uuidSchema.nullable().default(null) }),
} as const;

export type RecipeParams = { [K in RecipeKey]: z.infer<(typeof recipeParams)[K]> };

export const RULE_STATES = ['active', 'paused', 'error'] as const;
export type RuleState = (typeof RULE_STATES)[number];

export interface AutomationRuleDto {
  id: string;
  projectId: string;
  recipe: RecipeKey;
  trigger: TriggerKind;
  name: string;
  params: Record<string, unknown>;
  state: RuleState;
  /** in wessen Namen die Regel handelt (Projektleitung, die sie eingerichtet hat) */
  ownerId: string | null;
  /** Grund, falls `error` (z. B. „nicht mehr berechtigt“) */
  problem: string | null;
  version: number;
  updatedAt: string;
  lastRun: AutomationRunDto | null;
}

export interface AutomationRunDto {
  id: string;
  ruleId: string;
  ruleVersion: number;
  state: 'done' | 'skipped' | 'failed';
  /** verständlicher Grund („Bedingung nicht erfüllt: …“, „nicht mehr berechtigt“, „schon ausgeführt“) */
  reason: string;
  target: { kind: string; id: string; title: string | null } | null;
  /** was die Regel getan hat (Klartext) */
  effects: string[];
  createdAt: string;
}

/** Vorschau/Testlauf: was die Regel mit diesem Beispiel tun würde – ohne Schreibwirkung */
export interface AutomationPreviewDto {
  wouldRun: boolean;
  reason: string;
  effects: string[];
  target: { kind: string; id: string; title: string | null } | null;
}

export const createRuleInput = z.object({ opId: opIdSchema, id: uuidSchema, recipe: z.enum(RECIPE_KEYS), name: z.string().trim().min(1).max(120), params: z.record(z.string(), z.unknown()), state: z.enum(['active', 'paused']).default('active') });
export const updateRuleInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ name: z.string().trim().min(1).max(120), params: z.record(z.string(), z.unknown()), state: z.enum(['active', 'paused']) }) });
/** Knopf auslösen (A03 im Projekt, A07 an einer Aufgabe) – `opId` macht Doppelklicks wirkungslos */
export const runRuleInput = z.object({ opId: opIdSchema, taskId: uuidSchema.optional() });
export const previewRuleInput = z.object({ recipe: z.enum(RECIPE_KEYS), params: z.record(z.string(), z.unknown()), target: z.object({ kind: z.string().max(20), id: uuidSchema }).optional() });

/** Knöpfe, die eine Person im Projekt sieht (nur aktive Regeln mit manuellem Auslöser) */
export interface ManualRuleDto {
  id: string;
  label: string;
  trigger: 'manual.project' | 'manual.task';
}
