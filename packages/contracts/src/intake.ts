import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import type { TaskDto } from './projects.js';
import { conditionProblem, DAY_PATTERN, isPlausibleDay } from '@werft/domain';

/**
 * Project input (Developer report G03/G04 + Supplementary report “Input”, ADR 0064): A place for new requests
 * from manual entry, form and mail. A task is not a task; work is expressly created from it (“Originated from”)
 * or assigned. Submitters never receive project access.
 */
export const INTAKE_SOURCES = ['manual', 'form', 'mail'] as const;
export type IntakeSource = (typeof INTAKE_SOURCES)[number];
/** New → In clarification or assigned → Completed; spam/rejected separated. reopening remains possible. */
export const INTAKE_STATES = ['new', 'clarify', 'assigned', 'closed', 'spam'] as const;
export type IntakeState = (typeof INTAKE_STATES)[number];
/** incoming (original), internal note, outgoing response */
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
  /** Requirement: new message after completion or explicitly marked */
  needsReply: boolean;
  senderName: string | null;
  senderEmail: string | null;
  formId: string | null;
  formTitle: string | null;
  /** Result/justification on completion */
  result: string | null;
  /** short, non-taxable receipt number (for queries) */
  receipt: string;
  receivedAt: string;
  updatedAt: string;
  version: number;
  /** Number of assigned/derived content visible to the person */
  relations: number;
  messages: number;
  /** ADR 0090: shortened after retention period (messages, attachments, sender removed) */
  redactedAt?: string | null;
  /** 0.311: received when the contingent was already full – does not count as a place until someone makes advance */
  waitlisted?: boolean;
}

/** ADR 0090: Retention of completed tasks – zero = never automatically */
export const intakeRetentionInput = z.object({ opId: opIdSchema, days: z.number().int().min(30).max(3650).nullable() });
export interface IntakeRetentionDto {
  days: number | null;
  /** may change the deadline (project management) */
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
  /** Starting: waited / sent / failed */
  delivery: 'queued' | 'sent' | 'failed' | null;
  /** automatic response (absence) – does not open anything again */
  auto: boolean;
  createdAt: string;
  /** ADR 0065: attachments of incoming mail (download only via the protected route) */
  attachments?: { id: string; name: string; size: number; mime: string }[];
}

export interface IntakeDetailDto {
  item: IntakeItemDto;
  messages: IntakeMessageDto[];
  /** Outgoing replies possible (consignor address available, shipment set up) */
  canReply: boolean;
  /** 0.99 (ADR 0099): Form process with status page – replies appear there (even without mail address) */
  statusPage: boolean;
  /** W2: History (input, state, jurisdiction, assignment, response) – oldest first */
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
  /** Counter per condition (visible only) */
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

/** Deduce task from the process – task and origin in one Operation; the operation remains */
export const intakeToTaskInput = z.object({
  opId: opIdSchema,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).nullable().optional(),
  listId: uuidSchema.optional(),
  /** ADR 0112: missing a list in the area of the operation, create it in the same step */
  safeList: z.boolean().optional(),
  /** Create another task despite already derived work (after request, 409 `already_derived`) */
  again: z.boolean().optional(),
  /** 0.131 (R03): the task explicitly also show people who do not see the case (after preview, 409 `wider_audience`) */
  allowWider: z.boolean().optional(),
  /** ADR 0305: carry mapped form answers into the task (default on) */
  carry: z.boolean().optional(),
});

/** Assign (or solve) existing work – no duplicate; several tasks may concern the same task */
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

/* ---------- Forms (G03) ---------- */

/** ADR 0073: `file` = file upload (up to three files per field, types tested) */
/** 0.99 (ADR 0099): `multi` = multiple selection (list of options), `number` = number (optional with limits) */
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
/** Meaning of a field for the operation: Subject, Name, Mail of the sender */
export const FORM_FIELD_ROLES = ['subject', 'name', 'email'] as const;

export const formFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(200),
  kind: z.enum(FORM_FIELD_KINDS),
  required: z.boolean(),
  help: z.string().trim().max(500).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  role: z.enum(FORM_FIELD_ROLES).optional(),
  /** ADR 0092: only show if an earlier selection/tick box has one of these values */
  showIf: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), values: z.array(z.string().trim().min(1).max(200)).min(1).max(30) }).optional(),
  /** Number: Limits (including) */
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
  /** Public address (only line) */
  token: string;
  /** 0.99: Have your email address confirmed before the submission comes in */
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

/** ADR 0252: Delete form – Remain operations */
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

/** Public view of a form – nothing about the project except the form itself */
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
  /** generated by the browser: double sending results in the same receipt */
  submissionId: uuidSchema,
  answers: z.record(z.string().max(40), z.union([z.string().max(10_000), z.boolean(), z.array(z.string().max(200)).max(30)])),
  /** Honeypot: People Leave It Empty */
  website: z.string().max(200).optional(),
  /** ADR 0317: solved computing task (base64 JSON as in the ALTCHA protocol) */
  altcha: z.string().max(2000).optional(),
});

/** ADR 0073: Uploaded file of a public form (before sending) */
export interface FormUploadDto {
  id: string;
  name: string;
  size: number;
}
export const FORM_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const FORM_UPLOAD_PER_FIELD = 3;
/** Allowed types (file extension) – content is additionally checked at the beginning of the file */
export const FORM_UPLOAD_TYPES = ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'] as const;

export interface FormReceiptDto {
  /** zero, as long as the email address is not yet confirmed (`pending`) */
  receipt: string | null;
  confirm: string;
  /** 0.99: own close access to the status page (`/stand/<token>`) – never the project link */
  status: string | null;
  /** Confirmation email sent; the submission comes only after clicking on the receipt */
  pending?: boolean;
  /** 0.311: on the waiting list at this position (1 = next) */
  waitlist?: number;
  brand?: import('./administration.js').PublicBrandDto;
}

export type FormAnswer = string | boolean | string[];

/** 0.99 (ADR 0099): Status page of a submission – only your own details, team answers and status */
export const PUBLIC_STATES = ['received', 'clarify', 'working', 'closed'] as const;
export interface PublicStatusDto {
  title: string;
  subject: string;
  receipt: string;
  receivedAt: string;
  state: (typeof PUBLIC_STATES)[number];
  /** Complete possible (not completed) */
  canAdd: boolean;
  /** 0.311: still on the waiting list */
  waitlisted?: boolean;
  messages: { id: string; from: 'you' | 'team'; body: string; at: string }[];
  instanceName: string;
  brand?: import('./administration.js').PublicBrandDto;
}
export const addStatusMessageInput = z.object({ id: uuidSchema, body: z.string().trim().min(1).max(10_000) });

/* ---------- mail input (G04), ADR 0065 ---------- */

export interface IntakeChannelDto {
  /** set up on this installation (IMAP and input address) */
  configured: boolean;
  /** Plus address of the project (zero = none yet) */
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
