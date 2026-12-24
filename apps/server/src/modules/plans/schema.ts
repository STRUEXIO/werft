import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { PlanElement } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectEvent } from '../schedule/schema.js';

/**
 * ADR 0357: plans – seating, room and site plans. Elements (tables, chair rows, areas, markers …) are drawn on a
 * blank grid or a background picture (floor plan, site map). The picture is a normalised JPEG in file storage.
 */
export const projectPlan = pgTable(
  'project_plan',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    /** the event this plan belongs to (optional) */
    eventId: uuid('event_id').references(() => projectEvent.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    width: integer('width').notNull().default(1200),
    height: integer('height').notNull().default(800),
    grid: boolean('grid').notNull().default(true),
    notes: text('notes').notNull().default(''),
    elements: jsonb('elements').$type<PlanElement[]>().notNull().default([]),
    /** background picture (JPEG) in file storage */
    storageKey: text('storage_key'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_plan_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
