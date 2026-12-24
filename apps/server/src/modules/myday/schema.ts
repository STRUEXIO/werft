import { date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { MyDayPrefs } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { task } from '../tasks/schema.js';

/**
 * “Remark for today” (package P7): personal selection for My Day – no project data, invisible to others. Stay
 * until the task is completed or the person removes it again.
 */
export const myDay = pgTable(
  'my_day',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    /** Briefing AF16: self-selected order of the daily focus (zero = after time of earmarking) */
    rank: integer('rank'),
    /** Briefing AF16: “marked for tomorrow” – from this day (calendar day of the person) in focus; zero = immediately */
    forDay: date('for_day', { mode: 'string' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.taskId] }),
    index('my_day_task_idx').on(t.taskId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** 0.156 (ADR 0158): personal settings of My Day (building blocks, order, compact, project filters) – per account */
export const userDayPrefs = pgTable('user_day_prefs', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  prefs: jsonb('prefs').$type<MyDayPrefs>().notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
