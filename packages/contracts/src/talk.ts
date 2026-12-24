import { z } from 'zod';
import { COMMENT_MAX, REACTIONS, validDescription, descriptionText, type DescriptionNode } from '@werft/domain';
import type { ReactionDto } from './collab.js';
import type { TaskDto } from './projects.js';
import type { AiActionDto, AssistantSourceDto } from './ai.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Paket P13: Gespräche (Diskussionen und Projektchat) ---------- */

/** Benachrichtigungen je Projekt: alles, nur Erwähnungen, stumm */
export const TALK_LEVELS = ['all', 'mentions', 'mute'] as const;
export type TalkLevel = (typeof TALK_LEVELS)[number];

/** Diskussion: Thema mit Eröffnungsbeitrag; autorengebunden (bearbeiten nur Autorin oder Projektleitung) */
export interface TopicDto {
  id: string;
  projectId: string;
  title: string;
  /** Klartext; Erwähnungen als `<@nutzer-id>` */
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
  /** daraus angelegte Aufgabe */
  taskId: string | null;
  /** Bereich (P14), null = Allgemein */
  areaId: string | null;
  /** Audit 0.36 F09: Entscheidung nötig – offen, solange `decision` fehlt */
  decisionNeeded: boolean;
  /** jüngste festgehaltene Entscheidung (frühere stehen im Thema) */
  decision: DecisionDto | null;
  /** Briefing AF24: aktuelles Ergebnis (null = keins oder zurückgenommen) */
  result: TopicResultDto | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
}

/** Thema in der Liste, mit „neu für mich“ */
export interface TopicListItemDto extends TopicDto {
  unread: boolean;
  /** ADR 0250: wer mitredet (jüngste zuerst, höchstens 8; Verfasser:in des Themas eingeschlossen) */
  participants?: string[];
  /** ADR 0250: Antworten seit dem letzten Lesen, nicht von mir */
  newReplies?: number;
  /** ADR 0250: Anfang der jüngsten Antwort (Erwähnungen aufgelöst), null = noch keine Antwort */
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

/** Audit 0.36 F09: Bezug einer Entscheidung – Notiz oder Datei, mit fester Fassung, sofern es eine gibt */
export interface DecisionRefDto {
  kind: 'page' | 'file';
  id: string;
  /** Titel bzw. Dateiname zum Zeitpunkt der Entscheidung */
  title: string;
  versionId: string | null;
  versionNumber: number | null;
  /** gibt es den Inhalt noch und sehe ich ihn? */
  available: boolean;
  /** Ordner der Datei (für den Link in die Ablage) */
  folderId: string | null;
}

/** Audit 0.36 F09: festgehaltene Entscheidung – unveränderlich; eine neue löst sie ab */
export interface DecisionDto {
  id: string;
  topicId: string;
  text: string;
  decidedBy: string | null;
  decidedAt: string;
  ref: DecisionRefDto | null;
  /** daraus angelegte Folgeaufgabe */
  taskId: string | null;
  /** abgelöst durch eine spätere Entscheidung */
  superseded: boolean;
}

/** Briefing AF24: Ergebnis eines Themas (aktuell bzw. Verlauf) */
export interface TopicResultDto {
  text: string;
  /** Bezug auf eine Antwort (deren Text zum Zeitpunkt des Festhaltens) */
  postId: string | null;
  setBy: string | null;
  setAt: string;
  /** zurückgenommen (nur im Verlauf) */
  cleared: boolean;
  /** die Antwort wurde danach bearbeitet bzw. gelöscht */
  postEdited: boolean;
  postGone: boolean;
}

export const setResultInput = z.object({
  opId: opIdSchema,
  /** eigene Zusammenfassung – oder leer lassen und `postId` angeben (dann zählt der Text der Antwort) */
  text: z.string().trim().max(5000).optional(),
  postId: uuidSchema.nullable().optional(),
});

export interface TopicDetailDto {
  topic: TopicDto;
  /** Briefing AF24: Verlauf der Ergebnisse, neueste zuerst (die erste ist die aktuelle, wenn nicht `cleared`) */
  results: TopicResultDto[];
  /** alle Entscheidungen, neueste zuerst */
  decisions: DecisionDto[];
  posts: PostDto[];
  /** bis wann ich das Thema gelesen hatte (vor diesem Aufruf) – „neu“-Linie */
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
  /** alt → neu */
  items: ChatMessageDto[];
  before: string | null;
}

/** Mein Stand in den Gesprächen eines Projekts */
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
/** ADR 0215: `quote` = markierte Stelle (sonst der ganze Beitrag), `reply` = Hinweis im Gespräch */
export const talkToTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), quote: z.string().trim().min(1).max(5000).optional(), reply: z.boolean().optional() });
export const talkSettingsInput = z.object({ opId: opIdSchema, level: z.enum(TALK_LEVELS) });
export const talkReadInput = z.object({ opId: opIdSchema, at: z.iso.datetime({ offset: true }).optional() });

/** Audit 0.36 F09: Entscheidung festhalten – mit Bezug und optional einer Folgeaufgabe */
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
