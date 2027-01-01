import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Audit 0.36 Stage C: Approval ADR 0035 ---------- */

/** What can be removed: task, note (page) or file – each in a fixed version */
export const APPROVAL_KINDS = ['task', 'page', 'file'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
/** open · accepted · requested changes · withdrawn */
export const APPROVAL_STATES = ['pending', 'approved', 'changes', 'withdrawn'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export interface ApprovalDto {
  id: string;
  projectId: string;
  kind: ApprovalKind;
  targetId: string;
  /** Title or file name at the time of request */
  title: string;
  /** Version (file) or version (note) that is accepted; for tasks zero (status = time) */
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
  /** Content changed since the request (the approval applies to the version at that time) */
  changedSince: boolean;
  /** Folder of the file (for the link to the shelf) */
  folderId: string | null;
  /** ADR 0086: Part of a approval process (run, stage) */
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

/* ---------- approval procedure (G10), ADR 0086 ---------- */

/**
 * A run has orderly steps on one fixed version; each stage consists of explicit approval requests and
 * determines whether all or one person is sufficient. Later stages begin only after the intended result.
 * “Changes” stop the run; a new version needs a new run (never silently transferred). Automations never agree.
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
  /** Follow-up work: arises as a task only when the whole run is taken off */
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
  /** Content has a newer version than that of the run – a new run would be necessary */
  changedSince: boolean;
  /** The current stage cannot reach its required votes. */
  blocked: boolean;
  /** Even substituting every pending request would leave too few votes. */
  restartRequired: boolean;
  steps: RunStepDto[];
}

/* ---------- release register (W 4), ADR 0071 ---------- */

export const REGISTER_FILTERS = ['mine', 'open', 'decided'] as const;
export type RegisterFilter = (typeof REGISTER_FILTERS)[number];

/**
 * One line in the register: approval ()`approval`) or conversational decision (`decision`, the latest for each
 * topic; a topic with "need to make a decision" without a decision is open.
 */
export interface RegisterItemDto {
  key: string;
  type: 'approval' | 'decision';
  id: string;
  /** ADR 0077: Decision requests additionally `draft` (visible only to the creator) */
  state: 'pending' | 'approved' | 'changes' | 'withdrawn' | 'open' | 'decided' | 'draft';
  title: string;
  target: { kind: 'task' | 'page' | 'file' | 'topic' | 'decision'; id: string; folderId: string | null; gone: boolean };
  versionNumber: number | null;
  changedSince: boolean;
  /** Request: Requested person; decision: who made the decision */
  responsibleId: string | null;
  requestedBy: string | null;
  dueDate: string | null;
  /** Decision text or commentary on approval */
  text: string | null;
  /** Conversation decision: number of previous (replaced) decisions in the topic */
  earlier: number;
  at: string;
}
export interface RegisterDto {
  filter: RegisterFilter;
  counts: Record<RegisterFilter, number>;
  items: RegisterItemDto[];
}
