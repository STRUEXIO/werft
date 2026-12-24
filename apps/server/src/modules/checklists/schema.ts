import { boolean, foreignKey, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { positionText, ts } from '../../platform/db/types.js';
import { task } from '../tasks/schema.js';

/**
 * Checklist on a task (package P8): easy points without your own responsibility or events. A point can be
 * upgraded to the subtask (remain text and completed state, upgrade control rules "checklist point").
 */
export const checklistItem = pgTable(
  'checklist_item',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    text: text('text').notNull(),
    done: boolean('done').notNull().default(false),
    position: positionText('position').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('checklist_task_idx').on(t.taskId, t.position),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
