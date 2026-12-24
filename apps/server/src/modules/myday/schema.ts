import { date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { MyDayPrefs } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { task } from '../tasks/schema.js';

/**
 * „Für heute vormerken“ (Paket P7): persönliche Auswahl für Mein Tag – keine Projektdaten, für andere unsichtbar.
 * Bleibt, bis die Aufgabe erledigt ist oder die Person sie wieder entfernt.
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
    /** Briefing AF16: selbst gewählte Reihenfolge des Tagesfokus (null = nach Zeitpunkt des Vormerkens) */
    rank: integer('rank'),
    /** Briefing AF16: „für morgen vorgemerkt“ – ab diesem Tag (Kalendertag der Person) im Fokus; null = sofort */
    forDay: date('for_day', { mode: 'string' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.taskId] }),
    index('my_day_task_idx').on(t.taskId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** 0.156 (ADR 0158): persönliche Einstellungen von Mein Tag (Bausteine, Reihenfolge, kompakt, Projektfilter) – je Konto */
export const userDayPrefs = pgTable('user_day_prefs', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  prefs: jsonb('prefs').$type<MyDayPrefs>().notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
