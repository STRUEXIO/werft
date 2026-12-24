import { index, jsonb, pgTable, primaryKey, smallint, text, uuid } from 'drizzle-orm/pg-core';
import type { AssistantSourceDto } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/** F15 (ADR 0296): weekly status report draft by mail – each person subscribes for themselves per project */
export const aiWeekly = pgTable(
  'ai_weekly',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** 1 = Monday … 5 = Friday */
    weekday: smallint('weekday').notNull(),
    lastSentAt: ts('last_sent_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index('ai_weekly_weekday_idx').on(t.weekday)],
);

/**
 * ADR 0319: the personal assistant conversation – only its owner reads it; kept 30 days. Sources are the found
 * items (kind, id, project, title) – opened later only with the reader's rights at that time.
 */
export const assistantMessage = pgTable(
  'assistant_message',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    text: text('text').notNull(),
    sources: jsonb('sources').$type<AssistantSourceDto[]>().notNull().default([]),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('assistant_message_user_idx').on(t.userId, t.createdAt)],
);

/**
 * ADR 0329: results of AI helpers that may later be noted in the AI journal (status assessment, file summary, form
 * evaluation, project plan). The journal entry is built from this stored result – never from text sent by the browser.
 * Kept 30 days.
 */
export const aiResult = pgTable(
  'ai_result',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    /** null for a plan drafted before its project exists */
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'status' | 'file' | 'forms' | 'plan' | 'material'>().notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    journaledAt: ts('journaled_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('ai_result_project_idx').on(t.projectId, t.createdAt)],
);
