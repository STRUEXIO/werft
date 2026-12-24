import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import type { TaskDto } from './projects.js';
import { conditionProblem, DAY_PATTERN, isPlausibleDay } from '@werft/domain';

/**
 * Projekteingang (Entwicklerbericht G03/G04 + Ergänzungsbericht „Eingang“, ADR 0064): EIN Ort für neue Anliegen aus
 * manueller Erfassung, Formular und Mail. Ein Vorgang ist keine Aufgabe; Arbeit entsteht ausdrücklich daraus
 * („Entstanden aus“) oder wird zugeordnet. Einreichende erhalten nie Projektzugang.
 */
export const INTAKE_SOURCES = ['manual', 'form', 'mail'] as const;
export type IntakeSource = (typeof INTAKE_SOURCES)[number];
/** Neu → In Klärung oder Zugeordnet → Abgeschlossen; Spam/abgewiesen getrennt. Wiederöffnen bleibt möglich. */
export const INTAKE_STATES = ['new', 'clarify', 'assigned', 'closed', 'spam'] as const;
export type IntakeState = (typeof INTAKE_STATES)[number];
/** eingehend (Original), interne Notiz, ausgehende Antwort */
export const INTAKE_DIRECTIONS = ['in', 'internal', 'out'] as const;
export type IntakeDirection = (typeof INTAKE_DIRECTIONS)[number];

export interface IntakeItemDto {
  id: string;
  projectId: string;
  areaId: string | null;
  source: IntakeSource;
  subject: string;
  state: IntakeState;
  assigneeId: string | null;
  /** Rückfragebedarf: neue Nachricht nach Abschluss oder ausdrücklich markiert */
  needsReply: boolean;
  senderName: string | null;
  senderEmail: string | null;
  formId: string | null;
  formTitle: string | null;
  /** Ergebnis/Begründung beim Abschließen */
  result: string | null;
  /** kurze, nicht erratbare Quittungsnummer (für Rückfragen) */
  receipt: string;
  receivedAt: string;
  updatedAt: string;
  version: number;
  /** Anzahl zugeordneter/abgeleiteter, für die Person sichtbarer Inhalte */
  relations: number;
  messages: number;
  /** ADR 0090: nach Aufbewahrungsfrist gekürzt (Nachrichten, Anhänge, Absender entfernt) */
  redactedAt?: string | null;
  /** 0.311: eingegangen, als das Kontingent schon voll war – zählt nicht als Platz, bis jemand nachrücken lässt */
  waitlisted?: boolean;
}

/** ADR 0090: Aufbewahrung abgeschlossener Vorgänge – null = nie automatisch */
export const intakeRetentionInput = z.object({ opId: opIdSchema, days: z.number().int().min(30).max(3650).nullable() });
export interface IntakeRetentionDto {
  days: number | null;
  /** darf die Frist ändern (Projektleitung) */
  canEdit: boolean;
}

export interface IntakeMessageDto {
  id: string;
  itemId: string;
  direction: IntakeDirection;
  body: string;
  authorId: string | null;
  fromName: string | null;
  fromEmail: string | null;
  toEmail: string | null;
  /** Ausgehend: wartet / versendet / fehlgeschlagen */
  delivery: 'queued' | 'sent' | 'failed' | null;
  /** automatische Antwort (Abwesenheit) – öffnet nichts wieder */
  auto: boolean;
  createdAt: string;
  /** ADR 0065: Anhänge eingehender Mails (Download nur über die geschützte Route) */
  attachments?: { id: string; name: string; size: number; mime: string }[];
}

export interface IntakeDetailDto {
  item: IntakeItemDto;
  messages: IntakeMessageDto[];
  /** ausgehende Antworten möglich (Absenderadresse vorhanden, Versand eingerichtet) */
  canReply: boolean;
  /** 0.99 (ADR 0099): Formular-Vorgang mit Statusseite – Antworten erscheinen dort (auch ohne Mailadresse) */
  statusPage: boolean;
  /** W2: Verlauf (Eingang, Zustand, Zuständigkeit, Zuordnung, Antwort) – älteste zuerst */
  history: IntakeHistoryDto[];
}
export interface IntakeHistoryDto {
  at: string;
  actorId: string | null;
  /** received · created · state · reopened · assigned · moved · task · related · unrelated · replied */
  kind: string;
  from?: string;
  to?: string;
  assigneeId?: string;
  source?: string;
  toKind?: string;
}

export interface IntakePageDto {
  items: IntakeItemDto[];
  /** Zähler je Zustand (nur Sichtbares) */
  counts: Record<IntakeState, number>;
  next: string | null;
}

const subject = z.string().trim().min(1).max(300);
const body = z.string().trim().min(1).max(20_000);

export const createIntakeInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  subject,
  body: body.optional(),
  areaId: uuidSchema.nullable().optional(),
  senderName: z.string().trim().max(200).nullable().optional(),
  senderEmail: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
});

export const updateIntakeInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    subject,
    state: z.enum(INTAKE_STATES),
    assigneeId: z.string().min(1).max(100).nullable(),
    needsReply: z.boolean(),
    result: z.string().trim().max(2000).nullable(),
    areaId: uuidSchema.nullable(),
    /** 0.311: move up from (false) or onto (true) the waiting list – only form items */
    waitlisted: z.boolean(),
  }),
});

export const intakeMessageInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  direction: z.enum(['internal', 'out']),
  body,
});

/** Aufgabe aus dem Vorgang ableiten – Aufgabe und Herkunft in EINER Operation; der Vorgang bleibt bestehen */
export const intakeToTaskInput = z.object({
  opId: opIdSchema,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).nullable().optional(),
  listId: uuidSchema.optional(),
  /** ADR 0112: fehlt im Bereich des Vorgangs eine Liste, sie im selben Schritt anlegen */
  safeList: z.boolean().optional(),
  /** trotz bereits abgeleiteter Arbeit eine weitere Aufgabe anlegen (nach Rückfrage, 409 `already_derived`) */
  again: z.boolean().optional(),
  /** 0.131 (R03): die Aufgabe ausdrücklich auch Personen zeigen, die den Fall nicht sehen (nach Vorschau, 409 `wider_audience`) */
  allowWider: z.boolean().optional(),
  /** ADR 0305: carry mapped form answers into the task (default on) */
  carry: z.boolean().optional(),
});

/** Bestehender Arbeit zuordnen (oder lösen) – kein Duplikat; mehrere Vorgänge dürfen dieselbe Aufgabe betreffen */
/** ADR 0315: several tasks from one intake item at once (AI suggestions) – same rules as `intakeToTaskInput` */
export const intakeToTasksInput = z.object({
  opId: opIdSchema,
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(500),
        description: z.string().max(5000).nullable().optional(),
        dueDate: z.string().regex(DAY_PATTERN).refine(isPlausibleDay, 'Ungültiges Datum').nullable().optional(),
        assigneeIds: z.array(uuidSchema).max(20).optional(),
      }),
    )
    .min(1)
    .max(30),
  safeList: z.boolean().optional(),
  allowWider: z.boolean().optional(),
});
/** `unassigned`: suggested people left out because they do not see the item's area */
export interface IntakeTasksResult {
  items: TaskDto[];
  unassigned: number;
}

export const intakeRelationInput = z.object({
  opId: opIdSchema,
  to: z.object({ kind: z.enum(['task', 'topic']), id: uuidSchema }),
  on: z.boolean(),
});

/* ---------- Formulare (G03) ---------- */

/** ADR 0073: `file` = Datei-Upload (bis zu drei Dateien je Feld, geprüfte Arten) */
/** 0.99 (ADR 0099): `multi` = Mehrfachauswahl (Liste von Optionen), `number` = Zahl (optional mit Grenzen) */
/** 0.296 (ADR 0303): `section` = heading with optional text and page break (no answer), `consent` = required consent checkbox */
export const FORM_FIELD_KINDS = ['text', 'long', 'email', 'phone', 'date', 'choice', 'multi', 'number', 'check', 'file', 'section', 'consent'] as const;
/** Kinds without an answer (layout only) */
export const FORM_LAYOUT_KINDS: readonly FormFieldKind[] = ['section'];
/** ADR 0305: which form fields may fill which task field (custom fields are checked against their kind when the task is created) */
export function taskTargetFits(kind: FormFieldKind, target: string): boolean {
  if (target === 'due') return kind === 'date';
  if (target === 'priority') return kind === 'choice';
  if (target === 'labels') return kind === 'choice' || kind === 'multi';
  return target.startsWith('field:') && kind !== 'section' && kind !== 'consent' && kind !== 'file' && kind !== 'multi';
}
/** Kinds whose value may be prefilled from the form address (`?key=value`) */
export const FORM_PREFILL_KINDS: readonly FormFieldKind[] = ['text', 'email', 'phone', 'date', 'choice', 'number'];
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];
/** Bedeutung eines Feldes für den Vorgang: Betreff, Name, Mail des Absenders */
export const FORM_FIELD_ROLES = ['subject', 'name', 'email'] as const;

export const formFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(200),
  kind: z.enum(FORM_FIELD_KINDS),
  required: z.boolean(),
  help: z.string().trim().max(500).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  role: z.enum(FORM_FIELD_ROLES).optional(),
  /** ADR 0092: nur zeigen, wenn ein früheres Auswahl-/Ankreuzfeld einen dieser Werte hat */
  showIf: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), values: z.array(z.string().trim().min(1).max(200)).min(1).max(30) }).optional(),
  /** Zahl: Grenzen (einschließlich) */
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  /** 0.296 (ADR 0303): section starts a new page of the form (multi-step form with progress) */
  page: z.boolean().optional(),
  /** 0.296 (ADR 0303): value may be prefilled from the form address; the person still sees and can change it */
  prefill: z.boolean().optional(),
  /** 0.298 (ADR 0305): carried into a task created from the item – due date, priority, labels (by name) or a custom field */
  task: z.string().regex(/^(due|priority|labels|field:[0-9a-f-]{36})$/).optional(),
});
export type FormField = z.infer<typeof formFieldSchema>;

export const FORM_STATES = ['draft', 'open', 'paused'] as const;

/** 0.297 (ADR 0304): an https origin (scheme, host, optional port – no path) allowed to embed a form */
export const embedOriginSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(/^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/, 'Bitte eine Adresse wie https://www.beispiel.de angeben (ohne Pfad).');
export const embedOriginsSchema = z.array(embedOriginSchema).max(10).refine((a) => new Set(a).size === a.length, 'Adresse doppelt');
export type FormState = (typeof FORM_STATES)[number];

export interface IntakeFormDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  intro: string;
  fields: FormField[];
  confirm: string;
  state: FormState;
  /** öffentliche Adresse (nur Leitung) */
  token: string;
  /** 0.99: E-Mail-Adresse bestätigen lassen, bevor die Einreichung in den Eingang kommt */
  verifyEmail: boolean;
  /** 0.296 (ADR 0303): quota – at most this many submissions, then the form closes itself (null = no limit) */
  limit: number | null;
  /** text shown once the quota is reached */
  limitText: string;
  /** 0.311: when the quota is reached, further submissions go onto a waiting list instead of being refused */
  waitlist: boolean;
  /** 0.317 (ADR 0317): additional spam protection – the browser solves a short computing task before sending */
  challenge: boolean;
  /** 0.297 (ADR 0304): https origins that may show the form in an iframe (empty = not embeddable) */
  embedOrigins: string[];
  version: number;
  updatedAt: string;
  submissions: number;
}

const fields = z
  .array(formFieldSchema)
  .min(1)
  .max(40)
  .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Feldschlüssel doppelt')
  .refine((f) => f.every((x) => (x.kind !== 'choice' && x.kind !== 'multi') || (x.options?.length ?? 0) > 0), 'Auswahl braucht Optionen')
  .refine((f) => f.every((x) => x.min === undefined || x.max === undefined || x.min <= x.max), 'Untergrenze größer als Obergrenze')
  .refine((f) => FORM_FIELD_ROLES.every((r) => f.filter((x) => x.role === r).length <= 1), 'Jede Bedeutung höchstens einmal')
  .refine((f) => f.every((x) => x.kind !== 'section' || (!x.required && !x.role && !x.prefill)), 'Abschnitte sind keine Eingabefelder')
  .refine((f) => f.every((x) => x.kind !== 'consent' || (x.required && !x.role && !x.prefill)), 'Einwilligung ist immer Pflicht')
  .refine((f) => f.every((x) => !x.page || x.kind === 'section'), 'Seitenumbruch nur an Abschnitten')
  .refine((f) => f.every((x) => !x.prefill || FORM_PREFILL_KINDS.includes(x.kind)), 'Diese Feldart kann nicht vorbelegt werden')
  .refine((f) => f.some((x) => x.kind !== 'section'), 'Mindestens ein Eingabefeld')
  .refine((f) => f.every((x) => !x.task || taskTargetFits(x.kind, x.task)), 'Diese Feldart passt nicht zu diesem Aufgabenfeld')
  .refine((f) => new Set(f.filter((x) => x.task).map((x) => x.task)).size === f.filter((x) => x.task).length, 'Jedes Aufgabenfeld höchstens einmal')
  .superRefine((f, c) => {
    const p = conditionProblem(f);
    if (p) c.addIssue({ code: 'custom', message: p });
  });

export const createFormInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: z.string().trim().min(1).max(200),
  intro: z.string().trim().max(4000).default(''),
  fields,
  confirm: z.string().trim().max(1000).default(''),
  areaId: uuidSchema.nullable().optional(),
  verifyEmail: z.boolean().default(false),
  limit: z.number().int().min(1).max(100_000).nullable().default(null),
  limitText: z.string().trim().max(1000).default(''),
  waitlist: z.boolean().default(false),
  challenge: z.boolean().default(false),
  embedOrigins: embedOriginsSchema.default([]),
});

/** ADR 0252: Formular löschen – Vorgänge bleiben */
export const deleteFormInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative() });
export const updateFormInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    title: z.string().trim().min(1).max(200),
    intro: z.string().trim().max(4000),
    fields,
    confirm: z.string().trim().max(1000),
    state: z.enum(FORM_STATES),
    areaId: uuidSchema.nullable(),
    verifyEmail: z.boolean(),
    limit: z.number().int().min(1).max(100_000).nullable(),
    limitText: z.string().trim().max(1000),
    waitlist: z.boolean(),
    challenge: z.boolean(),
    embedOrigins: embedOriginsSchema,
  }),
});

/** Öffentliche Sicht eines Formulars – nichts über das Projekt außer dem Formular selbst */
export interface PublicFormDto {
  title: string;
  intro: string;
  fields: FormField[];
  instanceName: string;
  brand?: import('./administration.js').PublicBrandDto;
  /** 0.296: places left under the quota (only when a limit is set) */
  left?: number;
  /** 0.311: all places taken – submitting puts the person on the waiting list */
  waitlist?: boolean;
  /** 0.317 (ADR 0317): fetch `/api/f/:token/challenge`, solve it and send the solution as `altcha` */
  challenge?: boolean;
}

/** ADR 0317: computing task in the format of the ALTCHA protocol */
export interface FormChallengeDto {
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  signature: string;
  maxnumber: number;
}

export const submitFormInput = z.object({
  /** vom Browser erzeugt: doppeltes Absenden ergibt dieselbe Quittung */
  submissionId: uuidSchema,
  answers: z.record(z.string().max(40), z.union([z.string().max(10_000), z.boolean(), z.array(z.string().max(200)).max(30)])),
  /** Honigtopf: Menschen lassen es leer */
  website: z.string().max(200).optional(),
  /** ADR 0317: solved computing task (base64 JSON as in the ALTCHA protocol) */
  altcha: z.string().max(2000).optional(),
});

/** ADR 0073: hochgeladene Datei eines öffentlichen Formulars (vor dem Absenden) */
export interface FormUploadDto {
  id: string;
  name: string;
  size: number;
}
export const FORM_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const FORM_UPLOAD_PER_FIELD = 3;
/** Erlaubte Arten (Dateiendung) – Inhalt wird zusätzlich am Dateianfang geprüft */
export const FORM_UPLOAD_TYPES = ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'] as const;

export interface FormReceiptDto {
  /** null, solange die E-Mail-Adresse noch nicht bestätigt ist (`pending`) */
  receipt: string | null;
  confirm: string;
  /** 0.99: eigener enger Zugang zur Statusseite (`/stand/<token>`) – nie der Projektlink */
  status: string | null;
  /** Bestätigungsmail verschickt; die Einreichung kommt erst nach dem Klick in den Eingang */
  pending?: boolean;
  /** 0.311: on the waiting list at this position (1 = next) */
  waitlist?: number;
  brand?: import('./administration.js').PublicBrandDto;
}

export type FormAnswer = string | boolean | string[];

/** 0.99 (ADR 0099): Statusseite einer Einreichung – nur eigene Angaben, Antworten des Teams und der Stand */
export const PUBLIC_STATES = ['received', 'clarify', 'working', 'closed'] as const;
export interface PublicStatusDto {
  title: string;
  subject: string;
  receipt: string;
  receivedAt: string;
  state: (typeof PUBLIC_STATES)[number];
  /** Ergänzen möglich (nicht abgeschlossen) */
  canAdd: boolean;
  /** 0.311: still on the waiting list */
  waitlisted?: boolean;
  messages: { id: string; from: 'you' | 'team'; body: string; at: string }[];
  instanceName: string;
  brand?: import('./administration.js').PublicBrandDto;
}
export const addStatusMessageInput = z.object({ id: uuidSchema, body: z.string().trim().min(1).max(10_000) });

/* ---------- Mail-Eingang (G04, ADR 0065) ---------- */

export interface IntakeChannelDto {
  /** auf dieser Installation eingerichtet (IMAP und Eingangsadresse) */
  configured: boolean;
  /** Plus-Adresse des Projekts (null = noch keine) */
  address: string | null;
  state: 'open' | 'paused' | null;
  areaId: string | null;
  version: number | null;
}

export const setChannelInput = z.object({
  opId: opIdSchema,
  state: z.enum(['open', 'paused']),
  areaId: uuidSchema.nullable().optional(),
});
