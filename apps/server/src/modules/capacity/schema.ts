import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';
import { workspace } from '../workspaces/schema.js';

/** F11 (ADR 0289): planned effort of a task – split among the assignees (default) or in full for each */
export const taskEffort = pgTable(
  'task_effort',
  {
    taskId: uuid('task_id')
      .primaryKey()
      .references(() => task.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    minutes: integer('minutes').notNull(),
    full: boolean('full').notNull().default(false),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('task_effort_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('task_effort_minutes', sql`${t.minutes} between 1 and 100000`),
  ],
);

/** Working hours per weekday (Monday first), kept by the person – without it availability is "not known" */
export const workPattern = pgTable('work_pattern', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  minutes: integer('minutes').array().notNull(),
  /** F10 (ADR 0290): out-of-office entries of the person's connected calendars count as absences */
  fromCalendar: boolean('from_calendar').notNull().default(true),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Absence of a person – only the kind (full/half day), never the reason */
export const absence = pgTable(
  'absence',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fromDay: date('from_day', { mode: 'string' }).notNull(),
    toDay: date('to_day', { mode: 'string' }).notNull(),
    kind: text('kind').$type<'full' | 'half'>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('absence_user_idx').on(t.userId, t.fromDay), check('absence_kind', sql`${t.kind} in ('full', 'half')`), check('absence_range', sql`${t.fromDay} <= ${t.toDay}`)],
);

/** Who may see the capacity of the whole team (besides workspace admins) – granted by workspace admins */
export const capacityViewer = pgTable(
  'capacity_viewer',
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
