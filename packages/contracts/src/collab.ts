import type { AiActionDto, AssistantSourceDto } from './ai.js';
import { z } from 'zod';
import { COMMENT_MAX, REACTIONS, validDescription, descriptionText, type DescriptionNode } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Comments ---------- */

export interface ReactionDto {
  emoji: string;
  userIds: string[];
}

export const COMMENT_KINDS = ['comment', 'test', 'insight', 'decision', 'update', 'quote'] as const;
export const TEST_STATUSES = ['pending', 'passed', 'failed', 'blocked'] as const;
const protocolDocSchema = /* @__PURE__ */ (() => z.custom<DescriptionNode>(validDescription, 'Ungültiges Prüfdokument').refine(doc => !validDescription(doc) || descriptionText(doc).trim().length <= COMMENT_MAX, 'Höchstens 10.000 Zeichen je Prüffeld.').nullable().optional())();
export const commentQuoteSchema = /* @__PURE__ */ (() => z.object({
  contactId: uuidSchema.nullable(), name: z.string().trim().max(200), occurredOn: z.iso.date().nullable(),
  origin: z.string().trim().max(240), note: z.string().trim().max(COMMENT_MAX), noteDoc: protocolDocSchema,
  attachmentIds: z.array(uuidSchema).max(30),
}).strict())();
export type CommentQuote = z.infer<typeof commentQuoteSchema>;
export const commentProtocolSchema = /* @__PURE__ */ (() => z.object({
  kind: z.enum(COMMENT_KINDS),
  expectation: z.string().trim().max(10000),
  result: z.string().trim().max(10000),
  expectationDoc: protocolDocSchema,
  resultDoc: protocolDocSchema,
  quote: commentQuoteSchema.optional(),
  status: z.enum(TEST_STATUSES),
}).strict().refine(p => p.kind === 'test' || (!p.expectation && !p.result && !p.expectationDoc && !p.resultDoc && p.status === 'pending'), 'Prüffelder gehören zu einem Testschritt').refine(p => p.kind === 'quote' || !p.quote, 'Quellenangaben gehören zu einem Zitat'))();
export type CommentProtocol = z.infer<typeof commentProtocolSchema>;
export const commentFilterSchema = /* @__PURE__ */ (() => z.object({
  commentId: uuidSchema.optional(),
  search: z.string().trim().max(200).optional(), kind: z.enum(COMMENT_KINDS).optional(),
  status: z.enum(TEST_STATUSES).optional(), author: z.string().max(100).optional(),
}))();
export type CommentFilter = z.infer<typeof commentFilterSchema>;
export interface CommentDto {
  protocol?: CommentProtocol | null;
  id: string;
  projectId: string;
  taskId: string;
  authorId: string | null;
  /** plain text; mentions as `<@nutzer-id>` */
  body: string;
  bodyDoc?: DescriptionNode | null;
  reactions: ReactionDto[];
  createdAt: string;
  editedAt: string | null;
  version: number;
  /** ADR 0324: answer of the AI assistant to „@KI“ in a comment – who asked, which comment, sources all readers may see */
  bot?: 'assistant';
  agentName?: string;
  sources?: AssistantSourceDto[];
  askedBy?: string | null;
  questionId?: string | null;
  /** ADR 0325: suggestions to take over with a button */
  actions?: AiActionDto[];
}

const bodySchema = z.string().trim().min(1, 'Bitte etwas schreiben').max(COMMENT_MAX);

const commentDocSchema = /* @__PURE__ */ (() => z.custom<DescriptionNode>(validDescription, 'Ungültiges Kommentardokument').refine(doc => { const text = validDescription(doc) ? descriptionText(doc).trim() : ''; return text.length > 0 && text.length <= COMMENT_MAX; }, 'Bitte einen Kommentar mit höchstens 10.000 Zeichen schreiben.').nullable().optional())();
export const createCommentInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, body: bodySchema, bodyDoc: commentDocSchema, protocol: commentProtocolSchema.optional() }))();
export const updateCommentInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), body: bodySchema, bodyDoc: commentDocSchema, protocol: commentProtocolSchema.optional() }))();
/**
 * ADR 0215: Task from a task comment – complete comment or marked position (`quote`), as a separate task
 * (selectable list, default: list of the task) or as a subtask. Comment and task are linked; `reply` writes a
 * note in the course (preference from project → workspace → instance).
 */
export const commentTaskInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  title: z.string().trim().min(1).max(500),
  quote: z.string().trim().min(1).max(5000).optional(),
  mode: z.enum(['task', 'subtask']).default('task'),
  listId: uuidSchema.optional(),
  safeList: z.boolean().optional(),
  reply: z.boolean().default(false),
}).strict())();
export interface CommentTaskDefaultsDto {
  /** effective ‘Respond in progress’ requirement */
  reply: boolean;
  /** Where the effective target comes from */
  origin: 'project' | 'workspace' | 'instance' | 'standard';
  /** Default without the project setting (to display "Accept") */
  inherited: boolean;
  inheritedOrigin: 'workspace' | 'instance' | 'standard';
}
export const reactInput = z.object({ opId: opIdSchema, emoji: z.enum(REACTIONS), on: z.boolean() });

export interface CommentPageDto {
  items: CommentDto[];
  /** older load: cursor; zero = start reached */
  before: string | null;
}

/* ---------- Annexes ---------- */

export interface AttachmentDto {
  id: string;
  projectId: string;
  taskId: string;
  uploaderId: string | null;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

/* ---------- Consequences and notifications ---------- */

export interface FollowDto {
  following: boolean;
  count: number;
}

export const NOTIFICATION_KINDS = ['mention', 'comment', 'assigned', 'completed', 'emergency', 'topic', 'reply', 'reminder', 'unblocked', 'approval', 'approved', 'changes', 'intake', 'intake_assigned', 'automation', 'decision', 'decided', 'shift', 'event', 'member_joined', 'chat', 'poll', 'quota', 'agent_review', 'agent_failed'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFY_EMAIL_MODES = ['off', 'instant', 'digest'] as const;
export const notifyRuleSchema = /* @__PURE__ */ (() => z.object({ inbox: z.boolean(), email: z.enum(NOTIFY_EMAIL_MODES), push: z.boolean() }).strict())();
export type NotifyRule = z.infer<typeof notifyRuleSchema>;
export type NotifyRules = Record<NotificationKind, NotifyRule>;
export const notifyOverridesSchema = /* @__PURE__ */ (() => z.partialRecord(z.enum(NOTIFICATION_KINDS), z.object({ inbox: z.boolean().optional(), email: z.enum(NOTIFY_EMAIL_MODES).optional(), push: z.boolean().optional() }).strict()))();
export type NotifyOverrides = z.infer<typeof notifyOverridesSchema>;
export const notifyRulesSchema = /* @__PURE__ */ (() => z.record(z.enum(NOTIFICATION_KINDS), notifyRuleSchema))();
export const DEFAULT_NOTIFY_RULES = /* @__PURE__ */ (() => Object.fromEntries(NOTIFICATION_KINDS.map(kind => {
  if (kind === 'agent_review' || kind === 'agent_failed') return [kind, { inbox: true, email: 'off', push: false }];
  return [kind, { inbox: true, email: kind === 'member_joined' ? 'instant' : 'digest', push: kind !== 'member_joined' }];
})) as NotifyRules)();
export function resolveNotifyRules(defaults: NotifyRules, overrides: NotifyOverrides): NotifyRules {
  return Object.fromEntries(NOTIFICATION_KINDS.map(kind => [kind, { ...defaults[kind], ...overrides[kind] }])) as NotifyRules;
}
export interface NotifyDefaultsDto { rules: NotifyRules; version: number }
export const notifyDefaultsPatch = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ rules: notifyRulesSchema }) }))();

export interface NotificationDto {
  targetPath?: string | null;
  actorImage?: string | null;
  id: string;
  kind: NotificationKind;
  projectId: string;
  projectName: string;
  taskId: string | null;
  /** Page in the notes (P12), otherwise zero */
  pageId: string | null;
  /** Conversations (P13): topic or chat message, otherwise zero */
  topicId: string | null;
  journalId?: string | null;
  messageId: string | null;
  /** File in the filing (approval, stage C), otherwise zero */
  fileId: string | null;
  /** ADR 0064: Process in the project input, otherwise zero */
  intakeId?: string | null;
  /** ADR 0077: Decision request, otherwise zero */
  decisionId?: string | null;
  /** ADR 0083: use, otherwise zero */
  shiftId?: string | null;
  /** ADR 0101: Event */
  eventId?: string | null;
  /** 0.308: Vote (reminder before deadline) */
  pollId?: string | null;
  /** Title of the task at the time of notification */
  title: string;
  excerpt: string | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: string;
  readAt: string | null;
  /** Briefing AF25: current status of the task (zero = no task or no longer there) – for direct actions */
  task?: { open: boolean; canComplete: boolean } | null;
}

export interface NotificationPageDto {
  items: NotificationDto[];
  unread: number;
  next: string | null;
}

/* ---------- Email, Push, Reminders (P23) ---------- */

export const DIGEST_MODES = ['off', 'daily', 'weekly'] as const;
export type DigestMode = (typeof DIGEST_MODES)[number];
/** Push: everything, only important (mentions, assignments, reminders, emergency access) or from */
export const PUSH_MODES = ['all', 'important', 'off'] as const;
export type PushMode = (typeof PUSH_MODES)[number];
/** These species are considered important (push level important) */
export const IMPORTANT_KINDS: readonly NotificationKind[] = ['mention', 'assigned', 'reminder', 'emergency', 'approval', 'changes', 'decision', 'shift'];

export interface PushDeviceDto {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface NotifyPrefsDto {
  overrides: NotifyOverrides;
  defaults: NotifyRules;
  effective: NotifyRules;
  digest: DigestMode;
  push: PushMode;
  /** Mail delivery set up on this instance? otherwise there is no summary. */
  mailEnabled: boolean;
  /** Public VAPID key for `pushManager.subscribe` */
  vapidKey: string;
  devices: PushDeviceDto[];
  /** ADR 0219: last adjusted by an instance admin – note for the person; zero = self-adjusted */
  adminSet: { at: string; by: string | null } | null;
  version: number;
}

export const notifyPrefsPatch = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int(),
  patch: patchOf({ digest: z.enum(DIGEST_MODES), push: z.enum(PUSH_MODES), overrides: notifyOverridesSchema }),
}))();

export const pushSubscribeInput = z.object({
  opId: opIdSchema,
  endpoint: z.url().max(2000).refine((u) => u.startsWith('https://'), 'Nur https-Endpunkte'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
  label: z.string().trim().min(1).max(80),
});

export interface ReminderDto {
  id: string;
  taskId: string;
  remindAt: string;
}

export const reminderInput = z.object({ opId: opIdSchema, at: z.iso.datetime({ offset: true }).nullable() });

export const markReadInput = z.object({ opId: opIdSchema, ids: z.array(z.uuid()).max(200).optional(), all: z.boolean().optional() });

/* ---------- History ---------- */

export interface ActivityDto {
  seq: number;
  type: string;
  actorId: string | null;
  actorName: string | null;
  entityId: string | null;
  /** What has changed (e.g. fields, titles) – see `ActivityMeta` */
  meta: ActivityMeta;
  createdAt: string;
}

export interface ActivityMeta {
  taskId?: string;
  title?: string;
  action?: 'created' | 'updated' | 'completed' | 'reopened' | 'moved' | 'archived' | 'restored' | 'assigned' | 'commented' | 'attached' | 'list-merged' | 'list-created' | 'section-created' | 'section-removed' | 'health' | 'pinned' | 'emergency' | 'file-added' | 'file-version' | 'file-deleted' | 'page-created' | 'page-archived' | 'page-restored' | 'page-version' | 'topic-created' | 'topic-resolved' | 'topic-reopened' | 'talk-task' | 'area-created' | 'area-dissolved' | 'area-team-only' | 'area-project-wide' | 'repeated' | 'shared' | 'unshared' | 'phase' | 'people-added' | 'topic-decided' | 'approval-requested' | 'approval-approved' | 'approval-changes' | 'approval-withdrawn' | 'external-locked' | 'external-unlocked' | 'guest-expired' | 'guest-restored' | 'tool-on' | 'tool-off' | 'event-created' | 'event-updated' | 'event-moved' | 'event-cancelled' | 'event-restored' | 'decision-drafted' | 'decision-requested' | 'decision-updated' | 'decision-recorded' | 'decision-superseded' | 'decision-withdrawn' | 'budget-line-created' | 'budget-line-updated' | 'budget-commitment' | 'budget-commitment-cancelled' | 'budget-expense' | 'budget-expense-corrected' | 'resource-created' | 'booking-created' | 'booking-cancelled' | 'shift-created' | 'shift-assigned' | 'shift-confirmed' | 'shift-declined' | 'goal-created' | 'goal-measured' | 'goal-state' | 'risk-created' | 'risk-reviewed' | 'run-started' | 'run-step' | 'run-approved' | 'run-stopped' | 'run-withdrawn' | 'approval-substituted' | 'baseline-created' | 'task-bound' | 'task-unbound' | 'project-archived' | 'project-restored' | 'tasks-moved-out' | 'tasks-moved-in' | 'status-rule' | 'status-override';
  fields?: string[];
  added?: string[];
  removed?: string[];
  excerpt?: string;
  name?: string;
  list?: string;
}

export interface ActivityPageDto {
  items: ActivityDto[];
  next: number | null;
}
