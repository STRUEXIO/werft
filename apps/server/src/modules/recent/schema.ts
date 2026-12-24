import { index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Briefing „Arbeitsfreude“ AF14: zuletzt selbst geöffnete Inhalte („Weiterarbeiten“ in der Lobby), geräteübergreifend.
 * Sparsam: je Inhalt nur der letzte Zeitpunkt und der zuletzt genutzte Bereich (z. B. Kommentare), höchstens 30 je
 * Person, auf Wunsch löschbar (Profil). Kein Verlauf, keine Auswertung, keine Entwürfe.
 */
export const userRecent = pgTable(
  'user_recent',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** task | page | file | topic */
    kind: text('kind').$type<'task' | 'page' | 'file' | 'topic'>().notNull(),
    targetId: uuid('target_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    /** zuletzt genutzter Bereich des Inhalts (z. B. `kommentare`) – nie Text oder Entwürfe */
    context: text('context'),
    usedAt: ts('used_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.targetId] }), index('user_recent_user_idx').on(t.userId, t.usedAt)],
);
