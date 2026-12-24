import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, date } from 'drizzle-orm/pg-core';
import type { DescriptionNode } from '@werft/domain';
import type { JournalKind } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { area } from '../areas/schema.js';

/** Fachlich gepflegtes Projektjournal; technische Historie bleibt im Ereignisstrom. */
export const journalEntry = pgTable('journal_entry', {
  id: uuid('id').primaryKey(), workspaceId: uuid('workspace_id').notNull(), projectId: uuid('project_id').notNull(),
  areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
  title: text('title').notNull(), kind: text('kind').$type<JournalKind>().notNull(), occurredOn: date('occurred_on').notNull(),
  body: text('body').notNull().default(''), bodyDoc: jsonb('body_doc').$type<DescriptionNode>(),
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  version: integer('version').notNull().default(1), createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(), archivedAt: ts('archived_at'),
  /** ADR 0214: nie in Journal-Freigabelinks */
  internal: boolean('internal').notNull().default(false),
  /** ADR 0326: written by the AI journal; one entry per project and period */
  aiPeriod: text('ai_period'),
}, t => [index('journal_timeline_idx').on(t.workspaceId, t.projectId, t.occurredOn, t.id),
  uniqueIndex('journal_ai_period').on(t.projectId, t.aiPeriod),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')]);

/** ADR 0220: Kommentare an Journaleinträgen (in der App und per Mail-Antwort). Nie in Journal-Freigabelinks. */
export const journalComment = pgTable('journal_comment', {
  id: uuid('id').primaryKey(), workspaceId: uuid('workspace_id').notNull(), projectId: uuid('project_id').notNull(),
  journalId: uuid('journal_id').notNull().references(() => journalEntry.id, { onDelete: 'cascade' }),
  authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  body: text('body').notNull(), mentions: text('mentions').array().notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(), deletedAt: ts('deleted_at'),
}, t => [index('journal_comment_entry_idx').on(t.journalId, t.createdAt),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')]);
