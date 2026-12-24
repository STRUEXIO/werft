import { z } from 'zod';
import { validDescription, type DescriptionNode } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import type { LinkedItemDto } from './projects.js';
import { linkRefSchema } from './projects.js';
import type { TalkAttachmentDto } from './talk.js';

export const JOURNAL_KINDS = ['update', 'email', 'meeting', 'call', 'decision', 'issue', 'test', 'insight', 'quote'] as const;
export type JournalKind = typeof JOURNAL_KINDS[number];
/** ADR 0216: Filter „Herkunft“ – woraus ein Eintrag entstanden ist (Datei umfasst Ordner); `none` = ohne Herkunft */
export const JOURNAL_ORIGINS = ['task', 'comment', 'page', 'topic', 'file', 'event', 'decision', 'none'] as const;
export type JournalOrigin = typeof JOURNAL_ORIGINS[number];
export interface JournalEntryDto {
  links?: LinkedItemDto[];
  id: string; projectId: string; areaId: string | null; title: string; kind: JournalKind;
  occurredOn: string; body: string; bodyDoc: DescriptionNode | null; attachments: TalkAttachmentDto[];
  authorId: string | null; createdAt: string; updatedAt: string; archived: boolean; version: number;
  /** ADR 0214: intern – erscheint in keinem Journal-Freigabelink */
  internal: boolean;
  /** ADR 0326: written by the AI journal – `day:…`, `week:…` or `manual:…` */
  aiPeriod?: string | null;
}
/** ADR 0326: AI journal of a project – summaries of a day or a week, with links to what changed */
export const AI_JOURNAL_MODES = ['off', 'daily', 'weekly'] as const;
export type AiJournalMode = (typeof AI_JOURNAL_MODES)[number];
export interface AiJournalDto {
  /** instance allows it, an AI endpoint exists and the workspace policy does not switch AI off */
  allowed: boolean;
  mode: AiJournalMode;
  /** ADR 0328: also an entry right away for decisions and reached milestones */
  events: boolean;
  /** may change the mode and write a summary now (project lead) */
  canManage: boolean;
}
export const aiJournalInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, mode: z.enum(AI_JOURNAL_MODES), events: z.boolean().optional() }).strict())();
export const aiJournalRunInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, period: z.enum(['day', 'week']) }).strict())();
const fields = /* @__PURE__ */ (() => ({
  title: z.string().trim().min(1).max(240), kind: z.enum(JOURNAL_KINDS),
  occurredOn: z.iso.date(), areaId: uuidSchema.nullable(), body: z.string().max(10000),
  bodyDoc: z.custom<DescriptionNode>(validDescription).nullable(),
  attachmentIds: z.array(uuidSchema).max(30),
  internal: z.boolean(),
}))();
export const createJournalInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, ...fields, internal: z.boolean().default(false), source: linkRefSchema.optional() }).strict())();
export const updateJournalInput = /* @__PURE__ */ (() => patchOf({ ...fields, archived: z.boolean(), opId: opIdSchema, expectedVersion: z.number().int().min(1) }).and(z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(1) })))();
export interface ProjectStatisticsDto {
  total: number; open: number; done: number; overdue: number;
  /** ADR 0246: open, due in the next seven days (today included) */
  dueWeek: number;
  status: { id: string; title: string; color: string | null; count: number }[];
  areas: { id: string | null; title: string; color: string | null; count: number }[];
  assignees: { id: string | null; title: string; count: number }[];
  trend: { day: string; created: number; completed: number }[];
  /** ADR 0245: open tasks per assigned person – due in the next seven days (today included) and overdue */
  week: { id: string; title: string; due: number; overdue: number }[];
}

/** ADR 0220: Kommentar an einem Journaleintrag (nie in Freigabelinks) */
export interface JournalCommentDto {
  id: string;
  journalId: string;
  authorId: string | null;
  body: string;
  createdAt: string;
}
export const createJournalCommentInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, body: z.string().trim().min(1).max(10000) }).strict())();
