import type { AiActionDto, AssistantSourceDto, CommentProtocol } from '@werft/contracts';
import type { DescriptionNode } from '@werft/domain';
import { foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';

/**
 * Kommentare an Aufgaben (Paket P6, Regel R5: ohne Zusatzwerkzeug). Klartext, Erwähnungen als `<@id>`.
 * Gelöscht = ausgeblendet (`deleted_at`), wiederherstellbar.
 */
export const comment = pgTable(
  'comment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    bodyDoc: jsonb('body_doc').$type<DescriptionNode>(),
    protocol: jsonb('protocol').$type<CommentProtocol>(),
    mentions: text('mentions').array().notNull().default([]),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
    /** ADR 0324: answer of the AI assistant („@KI“) – no author; `askedBy`, the question comment and sources */
    bot: text('bot').$type<'assistant'>(),
    sources: jsonb('sources').$type<AssistantSourceDto[]>(),
    askedBy: text('asked_by').references(() => user.id, { onDelete: 'set null' }),
    questionId: uuid('question_id'),
    /** ADR 0325: suggestions that a person takes over with a button */
    actions: jsonb('actions').$type<AiActionDto[]>(),
  },
  (t) => [
    index('comment_task_idx').on(t.taskId, t.createdAt, t.id),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const commentReaction = pgTable(
  'comment_reaction',
  {
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comment.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId, t.emoji] })],
);
