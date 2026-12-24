import { boolean, check, foreignKey, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { workspace } from '../workspaces/schema.js';
import { projectEvent } from '../schedule/schema.js';

/**
 * Ressourcen & Einsätze (ADR 0083). Zeitintervalle halb offen [start_at, end_at). Bestätigte Buchungen prüft der
 * Dienst unter Sperre der Ressource (serialisiert) gegen Einheiten und Puffer.
 */
export const projectResource = pgTable(
  'project_resource',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /** ADR 0096: null = Ressource der Arbeitsgruppe (von allen Projekten buchbar, verwaltet von der Administration) */
    projectId: uuid('project_id'),
    areaId: uuid('area_id'),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('room'),
    units: integer('units').notNull().default(1),
    bufferMinutes: integer('buffer_minutes').notNull().default(0),
    note: text('note'),
    archived: boolean('archived').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_resource_project_idx').on(t.projectId),
    index('project_resource_ws_idx').on(t.workspaceId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('project_resource_units', sql`${t.units} >= 1`),
  ],
);

export const resourceBooking = pgTable(
  'resource_booking',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResource.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').references(() => projectEvent.id, { onDelete: 'set null' }),
    startAt: ts('start_at').notNull(),
    endAt: ts('end_at').notNull(),
    timeZone: text('time_zone').notNull(),
    quantity: integer('quantity').notNull().default(1),
    state: text('state').notNull().default('confirmed'),
    responsibleId: text('responsible_id').references(() => user.id, { onDelete: 'set null' }),
    note: text('note'),
    cancelReason: text('cancel_reason'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('resource_booking_resource_idx').on(t.resourceId, t.startAt),
    index('resource_booking_event_idx').on(t.eventId),
    check('resource_booking_interval', sql`${t.endAt} > ${t.startAt}`),
    check('resource_booking_state', sql`${t.state} in ('requested', 'confirmed', 'cancelled')`),
  ],
);

export const projectShift = pgTable(
  'project_shift',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    state: text('state').notNull().default('open'),
    startAt: ts('start_at').notNull(),
    endAt: ts('end_at').notNull(),
    timeZone: text('time_zone').notNull(),
    location: text('location'),
    eventId: uuid('event_id').references(() => projectEvent.id, { onDelete: 'set null' }),
    instructions: text('instructions'),
    material: text('material'),
    responseNote: text('response_note'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_shift_project_idx').on(t.projectId, t.startAt),
    index('project_shift_user_idx').on(t.userId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('project_shift_interval', sql`${t.endAt} > ${t.startAt}`),
    check('project_shift_state', sql`${t.state} in ('open', 'assigned', 'confirmed', 'declined')`),
  ],
);
