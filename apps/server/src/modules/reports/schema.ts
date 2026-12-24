import { foreignKey, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

export interface BaselineSnapshot {
  tasks: { id: string; title: string; due: string | null; start: string | null; milestone: boolean; areaId: string | null; done: boolean }[];
  events: { id: string; title: string; startDay: string | null; endDay: string | null; areaId: string | null }[];
}

/** Basisplan (ADR 0091): eingefrorener Terminstand – nie geändert, nur neu angelegt */
export const projectBaseline = pgTable(
  'project_baseline',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    snapshot: jsonb('snapshot').$type<BaselineSnapshot>().notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('project_baseline_project_idx').on(t.projectId, t.createdAt), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);
