import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { workspace } from '../workspaces/schema.js';
import { task } from '../tasks/schema.js';

/** Time & Evidence (ADR 0085) */
export const timeEntry = pgTable(
  'time_entry',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => task.id, { onDelete: 'set null' }),
    day: date('day', { mode: 'string' }).notNull(),
    minutes: integer('minutes').notNull(),
    activity: text('activity'),
    note: text('note'),
    /** 0.131 (R04): Task when moving to another project (“Key-n title”) – origin remains legible */
    taskLabel: text('task_label'),
    state: text('state').notNull().default('draft'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('time_entry_project_idx').on(t.projectId, t.day),
    index('time_entry_user_idx').on(t.userId, t.day),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('time_entry_minutes', sql`${t.minutes} between 1 and 1440`),
    check('time_entry_state', sql`${t.state} in ('draft', 'submitted')`),
  ],
);

/** Correction of a submitted booking: old → new with reason (only add) */
export const timeEntryChange = pgTable(
  'time_entry_change',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id').notNull(),
    projectId: uuid('project_id').notNull(),
    before: jsonb('before').notNull(),
    after: jsonb('after'),
    reason: text('reason'),
    changedBy: text('changed_by').references(() => user.id, { onDelete: 'set null' }),
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  (t) => [index('time_entry_change_entry_idx').on(t.entryId)],
);

/** Ongoing timer – maximum one per person and project */
export const timeTimer = pgTable(
  'time_timer',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => task.id, { onDelete: 'set null' }),
    activity: text('activity'),
    startedAt: ts('started_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/** Released proof: frozen version (never amended); a new version replaced with reference */
export const timeReport = pgTable(
  'time_report',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    number: integer('number').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    from: date('from_day', { mode: 'string' }).notNull(),
    to: date('to_day', { mode: 'string' }).notNull(),
    snapshot: jsonb('snapshot').notNull(),
    note: text('note'),
    supersedesId: uuid('supersedes_id'),
    releasedBy: text('released_by').references(() => user.id, { onDelete: 'set null' }),
    releasedAt: ts('released_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('time_report_number_idx').on(t.projectId, t.number),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0140: hourly rates per person (or standard for all: `user_id` null) with validity – only the management
 * maintains and sees them.
 */
export const timeRate = pgTable(
  'time_rate',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    cents: integer('cents').notNull(),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    validTo: date('valid_to', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('time_rate_project_idx').on(t.projectId, t.userId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);

/**
 * ADR 0140: which booking was already taken over as a cost with what amount – at most once per booking; a later
 * correction is taken over as a difference.
 */
export const timeCost = pgTable(
  'time_cost',
  {
    entryId: uuid('entry_id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    reportId: uuid('report_id').notNull(),
    expenseId: uuid('expense_id').notNull(),
    minutes: integer('minutes').notNull(),
    cents: integer('cents').notNull(),
    /** N03/N04 (0.141): Cost-effective version – person, day, applied sentence and accepting proof number */
    userId: text('user_id'),
    day: date('day', { mode: 'string' }),
    rateCents: integer('rate_cents'),
    reportNumber: integer('report_number'),
    taskId: uuid('task_id'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('time_cost_project_idx').on(t.projectId), foreignKey({ columns: [t.projectId], foreignColumns: [project.id] }).onDelete('cascade')],
);

/**
 * 0.141 (check 0.139.1 N03–N06): History of each cost booking from time – attach only. One line with difference
 * and reason (new, minutes, day, removed) per booking and takeover; the sum per expense gives its amount.
 */
export const timeCostLine = pgTable(
  'time_cost_line',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    entryId: uuid('entry_id').notNull(),
    reportId: uuid('report_id').notNull(),
    reportNumber: integer('report_number').notNull(),
    expenseId: uuid('expense_id'),
    userId: text('user_id'),
    taskId: uuid('task_id'),
    taskTitle: text('task_title'),
    day: date('day', { mode: 'string' }).notNull(),
    minutes: integer('minutes').notNull(),
    rateCents: integer('rate_cents'),
    /** Difference of this acquisition (cancellation negative) */
    cents: integer('cents').notNull(),
    reason: text('reason').$type<'new' | 'minutes' | 'day' | 'removed' | 'task'>().notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('time_cost_line_project_idx').on(t.projectId, t.entryId), index('time_cost_line_task_idx').on(t.taskId), foreignKey({ columns: [t.projectId], foreignColumns: [project.id] }).onDelete('cascade')],
);

/**
 * F12 (ADR 0288): who may evaluate times across all projects of a workspace (e.g. accounting) – granted by workspace
 * admins. Hours and activities only, no task content. Without the grant a person evaluates the projects they lead.
 */
export const timeViewer = pgTable(
  'time_viewer',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    grantedBy: text('granted_by').references(() => user.id, { onDelete: 'set null' }),
    grantedAt: ts('granted_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);
