import { date, foreignKey, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { RunSheetColumn, RunSheetLive, RunSheetRow } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectEvent } from '../schedule/schema.js';

/**
 * ADR 0342: run sheets („Minutenregie“) in the events tool. Rows are planned by duration (or a fixed start); `live`
 * holds what happened on the day (actual starts). Live control does not change `version`, so editing and running
 * the sheet at the same time do not get in each other's way.
 */
export const runSheet = pgTable(
  'run_sheet',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    /** ADR 0352: the event this plan belongs to (guest numbers, link from the event) */
    eventId: uuid('event_id').references(() => projectEvent.id, { onDelete: 'set null' }),
    /** ADR 0354: day relative to the event (template plans): from its first or last day plus `dayOffset` days;
     *  null = the plan only moves by the same number of days as the event */
    dayFrom: text('day_from').$type<'start' | 'end'>(),
    dayOffset: integer('day_offset').notNull().default(0),
    title: text('title').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    start: text('start').notNull(),
    timeZone: text('time_zone').notNull(),
    notes: text('notes').notNull().default(''),
    rows: jsonb('rows').$type<RunSheetRow[]>().notNull().default([]),
    /** ADR 0346: own columns (values live in each row's `extra`) */
    columns: jsonb('columns').$type<RunSheetColumn[]>().notNull().default([]),
    live: jsonb('live').$type<RunSheetLive>(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('run_sheet_project_idx').on(t.projectId, t.day),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
