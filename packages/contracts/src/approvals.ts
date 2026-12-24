import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Audit 0.36 Etappe C: Abnahme (ADR 0035) ---------- */

/** Was sich abnehmen lässt: Aufgabe, Notiz (Seite) oder Datei – jeweils in einer festen Fassung */
export const APPROVAL_KINDS = ['task', 'page', 'file'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
/** offen · abgenommen · Änderungen erbeten · zurückgezogen */
export const APPROVAL_STATES = ['pending', 'approved', 'changes', 'withdrawn'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export interface ApprovalDto {
  id: string;
  projectId: string;
  kind: ApprovalKind;
  targetId: string;
  /** Titel bzw. Dateiname zum Zeitpunkt der Anfrage */
  title: string;
  /** Fassung (Datei) bzw. Version (Notiz), die abgenommen wird; bei Aufgaben null (Stand = Zeitpunkt) */
  versionId: string | null;
  versionNumber: number | null;
  requestedBy: string | null;
  approverId: string | null;
  message: string | null;
  dueDate: string | null;
  state: ApprovalState;
  decidedAt: string | null;
  comment: string | null;
  createdAt: string;
  /** Inhalt seit der Anfrage verändert (die Abnahme gilt für die damalige Fassung) */
  changedSince: boolean;
  /** Ordner der Datei (für den Link in die Ablage) */
  folderId: string | null;
  /** ADR 0086: Teil eines Freigabeverfahrens (Lauf, Stufe) */
  runId?: string | null;
  stepIndex?: number | null;
}

export const APPROVAL_TEXT_MAX = 2000;
const text = z.string().trim().max(APPROVAL_TEXT_MAX);

export const requestApprovalInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  kind: z.enum(APPROVAL_KINDS),
  targetId: uuidSchema,
  approverId: z.string().min(1).max(100),
  message: text.optional(),
  dueDate: daySchema.nullable().optional(),
});

export const decideApprovalInput = z
  .object({ opId: opIdSchema, decision: z.enum(['approved', 'changes']), comment: text.optional() })
  .refine((x) => x.decision === 'approved' || !!x.comment, { message: 'Bitte kurz sagen, was sich ändern soll.', path: ['comment'] });

/* ---------- Freigabeverfahren (G10, ADR 0086) ---------- */

/**
 * Ein Lauf hat geordnete Stufen auf EINER festen Fassung; jede Stufe besteht aus ausdrücklichen Abnahmeanfragen und legt
 * fest, ob alle oder eine Person genügt. Spätere Stufen beginnen erst nach dem vorgesehenen Ergebnis. „Änderungen“ stoppt
 * den Lauf; eine neue Fassung braucht einen neuen Lauf (nie still übertragen). Automationen stimmen nie zu.
 */
export const RUN_STEP_MODES = ['all', 'any'] as const;
export type RunStepMode = (typeof RUN_STEP_MODES)[number];
export type RunState = 'running' | 'approved' | 'changes' | 'withdrawn';
export type RunStepState = 'waiting' | 'active' | 'approved' | 'changes' | 'stopped';
export const RUN_STEPS_MAX = 5;
export const RUN_APPROVERS_MAX = 10;

export const startRunInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  kind: z.enum(APPROVAL_KINDS),
  targetId: uuidSchema,
  steps: z
    .array(z.object({ name: z.string().trim().min(1, 'Bitte die Stufe benennen').max(80), mode: z.enum(RUN_STEP_MODES), approverIds: z.array(z.string().min(1).max(100)).min(1, 'Jede Stufe braucht mindestens eine Person').max(RUN_APPROVERS_MAX) }))
    .min(1)
    .max(RUN_STEPS_MAX),
  message: text.optional(),
  dueDate: daySchema.nullable().optional(),
  /** Folgearbeit: entsteht als Aufgabe erst, wenn der ganze Lauf abgenommen ist */
  followUp: z.string().trim().max(500).optional(),
});
export const substituteInput = z.object({ opId: opIdSchema, approvalId: uuidSchema, userId: z.string().min(1).max(100), reason: z.string().trim().min(1, 'Bitte den Grund der Vertretung angeben').max(500) });

export interface RunStepDto {
  index: number;
  name: string;
  mode: RunStepMode;
  state: RunStepState;
  approvals: ApprovalDto[];
}

export interface ApprovalRunDto {
  id: string;
  projectId: string;
  kind: ApprovalKind;
  targetId: string;
  title: string;
  versionId: string | null;
  versionNumber: number | null;
  state: RunState;
  currentStep: number;
  createdBy: string | null;
  createdAt: string;
  finishedAt: string | null;
  followUp: string | null;
  followTaskId: string | null;
  /** Inhalt hat eine neuere Fassung als die des Laufs – ein neuer Lauf wäre nötig */
  changedSince: boolean;
  /** aktive Stufe ohne offene Anfrage (z. B. Zugriff entzogen) – Vertretung nötig */
  blocked: boolean;
  steps: RunStepDto[];
}

/* ---------- Freigaben-Register (W4, ADR 0071) ---------- */

export const REGISTER_FILTERS = ['mine', 'open', 'decided'] as const;
export type RegisterFilter = (typeof REGISTER_FILTERS)[number];

/**
 * Eine Zeile im Register: Abnahme (`approval`) oder Gesprächsentscheidung (`decision`, je Thema die neueste; ein Thema
 * mit „Entscheidung nötig“ ohne Entscheidung ist offen). Nur Inhalte, die die Person sieht.
 */
export interface RegisterItemDto {
  key: string;
  type: 'approval' | 'decision';
  id: string;
  /** ADR 0077: Entscheidungsanfragen zusätzlich `draft` (nur für die anlegende Person sichtbar) */
  state: 'pending' | 'approved' | 'changes' | 'withdrawn' | 'open' | 'decided' | 'draft';
  title: string;
  target: { kind: 'task' | 'page' | 'file' | 'topic' | 'decision'; id: string; folderId: string | null; gone: boolean };
  versionNumber: number | null;
  changedSince: boolean;
  /** Abnahme: angefragte Person; Entscheidung: wer entschieden hat */
  responsibleId: string | null;
  requestedBy: string | null;
  dueDate: string | null;
  /** Entscheidungstext oder Kommentar zur Abnahme */
  text: string | null;
  /** Gesprächsentscheidung: Zahl früherer (ersetzter) Entscheidungen im Thema */
  earlier: number;
  at: string;
}
export interface RegisterDto {
  filter: RegisterFilter;
  counts: Record<RegisterFilter, number>;
  items: RegisterItemDto[];
}
