import { foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';

/** Colour labels per project (package P8); colours from a fixed selection (`LABEL_COLORS`) */
export const label = pgTable(
  'label',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('label_project_id_idx').on(t.projectId, t.id),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const taskLabel = pgTable(
  'task_label',
  {
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    labelId: uuid('label_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.labelId] }),
    index('task_label_label_idx').on(t.labelId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.labelId], foreignColumns: [label.projectId, label.id] }).onDelete('cascade'),
  ],
);
