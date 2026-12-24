import { boolean, foreignKey, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { positionText, ts } from '../../platform/db/types.js';
import { task } from '../tasks/schema.js';

/**
 * Checkliste an einer Aufgabe (Paket P8): leichte Punkte ohne eigene Zuständige oder Termine. Ein Punkt lässt sich
 * zur Unteraufgabe aufwerten (Text und Erledigt-Zustand bleiben, Bedienregeln „Checklistenpunkt aufwerten“).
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
