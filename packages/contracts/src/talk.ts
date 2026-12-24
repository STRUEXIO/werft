import { z } from 'zod';
import { COMMENT_MAX, REACTIONS, validDescription, descriptionText, type DescriptionNode } from '@werft/domain';
import type { ReactionDto } from './collab.js';
import type { TaskDto } from './projects.js';
import type { AiActionDto, AssistantSourceDto } from './ai.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Package P13: Conversations (discussions and project chat) ---------- */

/** Notifications per project: everything, just mentions, mute */
export const TALK_LEVELS = ['all', 'mentions', 'mute'] as const;
export type TalkLevel = (typeof TALK_LEVELS)[number];

/** Discussion: topic with opening contribution; author-related (edit only author or project management) */
export interface TopicDto {
  id: string;
  projectId: string;
  title: string;
  /** plain text; mentions as `<@nutzer-id>` */
  body: string;
  bodyDoc?: DescriptionNode | null;
  attachments?: TalkAttachmentDto[];
  authorId: string | null;
  reactions: ReactionDto[];
  replyCount: number;
  lastActivityAt: string;
  lastAuthorId: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  /** The task of this */
  taskId: string | null;
  /** Range (P14), zero = General */
  areaId: string | null;
  /** Audit 0.36 F09: Decision necessary – open as long as `decision` is missing */
  decisionNeeded: boolean;
  /** recent recorded decision (former ones are in the subject) */
  decision: DecisionDto | null;
  /** Briefing AF24: current result (zero = none or withdrawn) */
  result: TopicResultDto | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
}

/** Topic in the list, with “new for me” */
export interface TopicListItemDto extends TopicDto {
  unread: boolean;
  /** ADR 0250: who has a say (youngest first, maximum 8; author:included in the topic) */
  participants?: string[];
  /** ADR 0250: Answers since last reading, not from me */
  newReplies?: number;
  /** ADR 0250: Start of the most recent answer (mentions resolved), zero = no answer yet */
  lastPreview?: string | null;
}

export interface PostDto {
  id: string;
  projectId: string;
  topicId: string;
  body: string;
  bodyDoc?: DescriptionNode | null;
  attachments?: TalkAttachmentDto[];
  authorId: string | null;
  reactions: ReactionDto[];
  taskId: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
  /** ADR 0327: answer of the AI assistant to „@KI“ (no author) */
  bot?: 'assistant' | null;
  sources?: AssistantSourceDto[];
  askedBy?: string | null;
  questionId?: string | null;
  /** ADR 0328: suggestions with a button (task, event, note, link) */
  actions?: AiActionDto[];
}

/** Audit 0.36 F09: reference of a decision – note or file, with fixed version, if there is one */
export interface DecisionRefDto {
  kind: 'page' | 'file';
  id: string;
  /** Title or file name at the time of decision */
  title: string;
  versionId: string | null;
  versionNumber: number | null;
  /** Is there still content and do I see it? */
  available: boolean;
  /** Folder of the file (for the link to the shelf) */
  folderId: string | null;
}

/** Audit 0.36 F09: Recorded decision – immutable; a new one replaces it */
export interface DecisionDto {
  id: string;
  topicId: string;
  text: string;
  decidedBy: string | null;
  decidedAt: string;
  ref: DecisionRefDto | null;
  /** Subsequent task created therefrom */
  taskId: string | null;
  /** Replaced by a later decision */
  superseded: boolean;
}

/** Briefing AF24: Result of a topic (current or course) */
export interface TopicResultDto {
  text: string;
  /** Reference to a reply (the text of which is at the time of detention) */
  postId: string | null;
  setBy: string | null;
  setAt: string;
  /** Withdrawn (only in the course of) */
  cleared: boolean;
  /** The response was then processed or deleted. */
  postEdited: boolean;
  postGone: boolean;
}

export const setResultInput = z.object({
  opId: opIdSchema,
  /** own summary – or leave blank and specify `postId` (then the text of the answer counts) */
  text: z.string().trim().max(5000).optional(),
  postId: uuidSchema.nullable().optional(),
});

export interface TopicDetailDto {
  topic: TopicDto;
  /** Briefing AF24: progression of results, latest first (the first is the current, if not `cleared`) */
  results: TopicResultDto[];
  /** all decisions, latest first */
  decisions: DecisionDto[];
  posts: PostDto[];
  /** until when I had read the topic (before this call) – “new” line */
  readAt: string | null;
}

export interface ChatMessageDto {
  id: string;
  projectId: string;
  body: string;
  bodyDoc?: DescriptionNode | null;
  attachments?: TalkAttachmentDto[];
  authorId: string | null;
  reactions: ReactionDto[];
  taskId: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
  /** ADR 0327: answer of the AI assistant to „@KI“ (no author) */
  bot?: 'assistant' | null;
  sources?: AssistantSourceDto[];
  askedBy?: string | null;
  questionId?: string | null;
  /** ADR 0328: suggestions with a button (task, event, note, link) */
  actions?: AiActionDto[];
}

export interface ChatPageDto {
  /** Old → New */
  items: ChatMessageDto[];
  before: string | null;
}

/** My stand in the talks of a project */
export interface TalkStateDto {
  level: TalkLevel;
  chatReadAt: string | null;
  chatUnread: number;
  topicsUnread: number;
}

export interface TalkAttachmentDto {
  id: string; projectId: string; uploaderId: string | null; name: string; mime: string; size: number; createdAt: string;
}
const body = z.string().trim().max(COMMENT_MAX);
const attachmentIds = z.array(uuidSchema).max(30).optional();
const bodyDoc = z.custom<DescriptionNode>(validDescription, 'Ungültiges Dokument').refine(doc => !validDescription(doc) || descriptionText(doc).length <= COMMENT_MAX, 'Der Text ist zu lang.').nullable().optional();
const title = z.string().trim().min(1).max(200);
const version = z.number().int().nonnegative();

export const createTopicInput = z.object({ opId: opIdSchema, id: uuidSchema, title, body, bodyDoc, attachmentIds, areaId: uuidSchema.nullable().optional(), decisionNeeded: z.boolean().optional() });
export const updateTopicInput = z.object({ opId: opIdSchema, expectedVersion: version, patch: patchOf({ title, body, bodyDoc, attachmentIds, resolved: z.boolean(), decisionNeeded: z.boolean() }) });
export const createPostInput = z.object({ opId: opIdSchema, id: uuidSchema, body, bodyDoc, attachmentIds });
export const createMessageInput = z.object({ opId: opIdSchema, id: uuidSchema, body, bodyDoc, attachmentIds });
export const updateTalkBodyInput = z.object({ opId: opIdSchema, expectedVersion: version, body, bodyDoc, attachmentIds });
export const talkReactInput = z.object({ opId: opIdSchema, emoji: z.enum(REACTIONS), on: z.boolean() });
/** ADR 0215: `quote` = marked place (otherwise the whole post), `reply` = message in conversation */
export const talkToTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), quote: z.string().trim().min(1).max(5000).optional(), reply: z.boolean().optional() });
export const talkSettingsInput = z.object({ opId: opIdSchema, level: z.enum(TALK_LEVELS) });
export const talkReadInput = z.object({ opId: opIdSchema, at: z.iso.datetime({ offset: true }).optional() });

/** Audit 0.36 F09: Recording a decision – with reference to and optionally a follow-up task */
export const DECISION_MAX = 4000;
export const recordDecisionInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  text: z.string().trim().min(1, 'Bitte die Entscheidung kurz festhalten').max(DECISION_MAX),
  ref: z.object({ kind: z.enum(['page', 'file']), id: uuidSchema }).nullable().optional(),
  followUp: z.object({ title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional() }).optional(),
});

export interface TalkToTaskResultDto {
  task: TaskDto;
}
