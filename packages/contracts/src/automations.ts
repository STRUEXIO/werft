import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Automations (Developer report G02), ADR 0066: Rules in one sentence – triggers, conditions, actions –, first
 * as eight tested recipes on one Engine. Run on the server over permanent orders, with the same rights check as
 * humans, one-time effect and limited chain length. Never approvals, invitations, links or external mails.
 */
export const RECIPE_KEYS = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10', 'A11', 'A12', 'A13', 'A14'] as const;
export type RecipeKey = (typeof RECIPE_KEYS)[number];

export const TRIGGERS = ['intake.received', 'manual.project', 'task.unblocked', 'file.version', 'approval.changes', 'manual.task', 'time.anchor', 'task.milestoneDone', 'time.intake', 'time.due', 'budget.commitment', 'time.waiting', 'task.status', 'task.assigned', 'task.completed', 'task.reopened',
  // ADR 0377: further triggers of own rules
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

/** ADR 0127: The trigger of a rule (A14) is in its settings; all other recipes have a fixed one. */
export function triggerOf(recipe: RecipeKey, params: unknown): TriggerKind {
  if (recipe === 'A14') {
    const kind = (params as { when?: { kind?: string } } | null)?.when?.kind;
    return (kind && WHEN_TRIGGER[kind as A14When]) || 'task.status';
  }
  return RECIPE_TRIGGER[recipe];
}

/**
 * ADR 0377: Where a new task comes from – the “Ask is created” trigger only applies to the linked backgrounds.
 * manual: List, Board, Quick Entry, Subtask, Next Step · content: from note, comment, conversation, chat,
 * decision, event, file, check, destination, release · ai: AI suggestions · intake: input and forms ·
 * recurrence: recurring task · template: template or template package · import: file/tool import · api: API or
 * MCP access · rule: another rule
 */
export const TASK_ORIGINS = ['manual', 'content', 'ai', 'intake', 'recurrence', 'template', 'import', 'api', 'rule'] as const;
export type TaskOrigin = (typeof TASK_ORIGINS)[number];
export const DEFAULT_TASK_ORIGINS: TaskOrigin[] = ['manual', 'content', 'ai', 'intake', 'api'];

/** ADR 0377: Trigger of a Rule (A14) */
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

/** Time rules: run over daily matching, not over occasions */
export const TIME_TRIGGERS: readonly TriggerKind[] = ['time.anchor', 'time.intake', 'time.due', 'time.waiting', 'time.taskDue'];

const workdays = z.number().int().min(0).max(60);
const checklist = z.array(z.string().trim().min(1).max(500)).max(30);
const label = z.string().trim().min(1).max(60);
const title = z.string().trim().min(1).max(300);
/** Who gets the work generated: no one, a person, the triggering person or the role from the template */
const assignTo = z.union([z.object({ kind: z.literal('none') }), z.object({ kind: z.literal('person'), userId: z.string().min(1).max(100) }), z.object({ kind: z.literal('actor') }), z.object({ kind: z.literal('role'), roleKey: z.string().min(1).max(40) })]);
export type AssignTo = z.infer<typeof assignTo>;

export const recipeParams = {
  /** Sort A01 Request: Entry → Set area/responsible if form/source/response fit */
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
   * A02 First reaction: a process has been unprocessed in the entrance (“New”) since N working days once Remember
   * – the responsible person, otherwise the chosen person/role, otherwise the project management.
   */
  A02: z.object({ workdays: z.number().int().min(1).max(20).default(2), fallback: assignTo.default({ kind: 'none' }) }),
  /** A03 Package by button (e.g. “Prepare for implementation”): a task with checklist */
  A03: z.object({ label, title, checklist, listId: uuidSchema.nullable().default(null), assignTo: assignTo.default({ kind: 'none' }), dueInWorkdays: workdays.nullable().default(null), once: z.boolean().default(true) }),
  /** A04 Ready to work: all predecessors done → Set status/label (note already available) */
  A04: z.object({ statusId: uuidSchema.nullable().default(null), labelId: uuidSchema.nullable().default(null) }).refine((x) => x.statusId || x.labelId, 'Status oder Etikett wählen'),
  /** A05 Check draft: new file format → Check task exactly for this version */
  A05: z.object({ folderId: uuidSchema.nullable().default(null), assignTo: assignTo.default({ kind: 'none' }), dueInWorkdays: workdays.nullable().default(2), listId: uuidSchema.nullable().default(null) }),
  /** A06 Change requested: approval “Changes” → Prepare and re-link rework */
  A06: z.object({ assignTo: z.enum(['requester', 'none']).default('requester'), dueInWorkdays: workdays.nullable().default(2), listId: uuidSchema.nullable().default(null) }),
  /** A07 Prepare handover (button on task): Check details, handover note and follow-up */
  A07: z.object({
    label,
    require: z.array(z.enum(['assignee', 'due', 'description'])).max(3).default(['assignee', 'description']),
    note: z.boolean().default(true),
    followUpTitle: z.string().trim().min(1).max(300).default('Übernahme: {title}'),
    followUpAssignTo: assignTo.default({ kind: 'none' }),
  }),
  /** A08 Remember before deadline: bundle N working days of open preparation – once per person and occasion */
  A08: z.object({ anchor: z.union([z.literal('milestones'), z.string().regex(/^anchor:[a-z0-9_-]{1,40}$/)]).default('milestones'), workdays: z.number().int().min(1).max(20).default(3) }),
  /** A10 follow-up: Milestone completed → evaluation package (deadline from today, never old deadlines) */
  /**
   * A13 Deadline Exceeded (Supplementary Report: “Reminder/Escalation under Rule; No Automatic Consent”): Open
   * approval or decision request after their deadline → the requested/responsible person once remember; after
   * another N working days once Inform the requesting person or the project management.
   */
  A13: z.object({
    kinds: z.array(z.enum(['approval', 'decision'])).min(1).max(2).default(['approval', 'decision']),
    escalateAfter: z.number().int().min(1).max(20).nullable().default(3),
    escalateTo: z.enum(['requester', 'leads']).default('requester'),
  }),
  /**
   * Use A09 Helpers (ADR 0100): Submit a specific form (with confirmation only after clicking) → task to the
   * named person/role, linked to the task.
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
   * A11 Budget Check (ADR 0100): new or increased cost commitment from threshold or above the plan of the
   * position → request audit from responsible/person/director (Note).
   */
  A11: z
    .object({ minCents: z.number().int().min(0).max(100_000_000_00).nullable().default(100_000), overPlan: z.boolean().default(true), notify: assignTo.default({ kind: 'none' }) })
    .refine((x) => x.minCents !== null || x.overPlan, 'Schwelle oder „über Plan“ wählen'),
  /**
   * Pass on A12 service ADR 0100: Process “In clarification” has been waiting for an answer from the outside
   * since N working days (last message was ours) → Responsible or person / role / management once I'm going to
   * ask you, and I'm going to put a follow-up draft as an internal note.
   */
  A12: z.object({
    workdays: z.number().int().min(1).max(30).default(5),
    fallback: assignTo.default({ kind: 'none' }),
    draft: z.string().trim().max(2000).default('Guten Tag,\n\nwir wollten kurz nachhaken: Haben Sie unsere letzte Nachricht zu „{subject}“ erhalten? Für eine kurze Rückmeldung wären wir dankbar.\n\nViele Grüße'),
  }),
  /**
   * A14 Own Rule (ADR 0127, Review 0.111 U01): Trigger (task comes in a column / someone becomes responsible),
   * conditions over stable IDs (list, area, label, open only) and up to three actions (responsible, set due date,
   * label, notice, next step, column change with received closing).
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
      /** Days relative to maturity: −3 = three days before, 0 = on the day, 1 = one day after (past due) */
      z.object({ kind: z.literal('dueReached'), offsetDays: z.number().int().min(-30).max(30).default(0), offsetMinutes: z.number().int().min(-43200).max(43200).optional() }).refine(w => w.offsetMinutes === undefined || !w.offsetDays),
      z.object({ kind: z.literal('checklistDone') }),
      z.object({ kind: z.literal('unblocked') }),
      z.object({ kind: z.literal('fieldChanged'), fieldId: uuidSchema }),
    ]),
    if: z.object({ listId: uuidSchema.nullable().default(null), areaId: uuidSchema.nullable().default(null), labelId: uuidSchema.nullable().default(null), openOnly: z.boolean().default(true) }).default({ listId: null, areaId: null, labelId: null, openOnly: true }),
    then: z
      .array(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('status'), statusId: uuidSchema }),
          // 0.292 (ADR 0299): Column by type instead of by ID – the closing or first open column of the list of the task, whatever it is called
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
  /** on whose behalf the rule acts (project management that has set it up) */
  ownerId: string | null;
  /** Reason if `error` (e.g. "no longer entitled") */
  problem: string | null;
  version: number;
  updatedAt: string;
  lastRun: AutomationRunDto | null;
}

export interface AutomationRunDto {
  schedule?: { at: string; zone: string; finishedAt: string | null };
  assignment?: { repaired: boolean; intended: string; replacement?: string };
  id: string;
  ruleId: string;
  ruleVersion: number;
  state: 'done' | 'skipped' | 'failed';
  /** understandable reason (“condition not met:...”, “no longer justified”, “already executed”) */
  reason: string;
  target: { kind: string; id: string; title: string | null } | null;
  /** What the Rule Did (Clear Text) */
  effects: string[];
  createdAt: string;
}

/** Preview/Test run: what the rule would do with this example – without writing effect */
export interface AutomationPreviewDto {
  schedule?: { at: string; zone: string };
  approvalFollowUp?: boolean;
  wouldRun: boolean;
  reason: string;
  effects: string[];
  target: { kind: string; id: string; title: string | null } | null;
}

export const createRuleInput = z.object({ opId: opIdSchema, id: uuidSchema, recipe: z.enum(RECIPE_KEYS), name: z.string().trim().min(1).max(120), params: z.record(z.string(), z.unknown()), state: z.enum(['active', 'paused']).default('active') });
export const updateRuleInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ name: z.string().trim().min(1).max(120), params: z.record(z.string(), z.unknown()), state: z.enum(['active', 'paused']) }) });
/** Trigger button (A03 in the project, A07 on a task) – `opId` makes double clicks ineffective */
export const runRuleInput = z.object({ opId: opIdSchema, taskId: uuidSchema.optional() });
export const previewRuleInput = z.object({ approvalFollowUp: z.boolean().optional(), recipe: z.enum(RECIPE_KEYS), params: z.record(z.string(), z.unknown()), target: z.object({ kind: z.string().max(20), id: uuidSchema }).optional() });

/** Buttons that a person sees in the project (only active rules with manual shutter) */
export interface ManualRuleDto {
  id: string;
  label: string;
  trigger: 'manual.project' | 'manual.task';
}
