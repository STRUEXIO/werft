import { date, foreignKey, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { MaterialCount, MaterialRow } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectEvent } from '../schedule/schema.js';

/**
 * ADR 0347: material and rental lists – what goes out, what comes back, what is broken or missing. The plan (rows)
 * changes with `version`; counts are kept apart (atomic steps, no version) so several people can count at once.
 */
export const materialList = pgTable(
  'material_list',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    /** ADR 0352: the event this list belongs to */
    eventId: uuid('event_id').references(() => projectEvent.id, { onDelete: 'set null' }),
    outDay: date('out_day', { mode: 'string' }),
    backDay: date('back_day', { mode: 'string' }),
    notes: text('notes').notNull().default(''),
    rows: jsonb('rows').$type<MaterialRow[]>().notNull().default([]),
    counts: jsonb('counts').$type<Record<string, MaterialCount>>().notNull().default({}),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('material_list_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
