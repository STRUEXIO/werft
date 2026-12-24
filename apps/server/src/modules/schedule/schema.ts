import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { EventAgendaItem, EventAnchorRule, EventSeries } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Dates & Expiration, Level 1 (W3), ADR 0072: real events (meeting, workshop, day of the fair) – no tasks.
 * Without time, an event is a draft (no placeholder in the calendar) `start_day`/`end_day` (including, never
 * converted into 24h periods) `start_at`/`end_at` plus IANA-Zone in which the time is meant. cancellations
 * record the event in a comprehensible manner (`cancelled_at`), Deletion is only for drafts.
 */
export const projectEvent = pgTable(
  'project_event',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Area (zero = “general”) – visibility like other content */
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    allDay: boolean('all_day').notNull().default(true),
    startDay: date('start_day', { mode: 'string' }),
    endDay: date('end_day', { mode: 'string' }),
    startAt: ts('start_at'),
    endAt: ts('end_at'),
    timeZone: text('time_zone').notNull(),
    location: text('location'),
    /** ADR 0231: Link to online participation (separate from location; both = hybrid) */
    onlineUrl: text('online_url'),
    notes: text('notes'),
    responsibleIds: text('responsible_ids').array().notNull().default([]),
    /** ADR 0076: Program points (expiration) – only within the deadline, no own rights */
    agenda: jsonb('agenda').$type<EventAgendaItem[]>().notNull().default([]),
    /** ADR 0074: Date from a template – days relative to deadlines (walks along as long as not moved by hand) */
    anchorRule: jsonb('anchor_rule').$type<EventAnchorRule>(),
    /** ADR 0079: Series – each event is its own record; the common identifier, rule and number are */
    seriesId: uuid('series_id'),
    seriesIndex: integer('series_index'),
    seriesCount: integer('series_count'),
    seriesRule: jsonb('series_rule').$type<EventSeries>(),
    /** ADR 0080: Places (zero = unlimited) */
    capacity: integer('capacity'),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** ADR 0101: Detained as executed (who, when) – only past, uncancelled events */
    completedAt: ts('completed_at'),
    completedBy: text('completed_by').references(() => user.id, { onDelete: 'set null' }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_event_project_idx').on(t.projectId, t.startDay),
    index('project_event_at_idx').on(t.projectId, t.startAt),
    index('project_event_series_idx').on(t.seriesId, t.seriesIndex),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0101: Participation in an event – project members (never guests) with function and own response status.
 * Participation makes no one a project member; external participants lead “Persons & Participation” (ADR 0080).
 */
export const eventAttendee = pgTable(
  'event_attendee',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => projectEvent.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Function at the event (e.g. "Moderation", "Protocol") - separate from the answer */
    role: text('role'),
    response: text('response').$type<'open' | 'yes' | 'maybe' | 'no'>().notNull().default('open'),
    respondedAt: ts('responded_at'),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('event_attendee_user_idx').on(t.userId), index('event_attendee_project_idx').on(t.projectId)],
);
