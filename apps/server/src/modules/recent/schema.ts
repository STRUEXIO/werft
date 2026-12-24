import { index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Briefing “Jobby” AF14: last self-opened content (“Continuing work” in the lobby), cross-device. Sparse: only
 * the last time and the last area used per content (e.g. comments), maximum 30 per person, deleted on request
 * (profile).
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
    /** Recent area of content (e.g. `kommentare`) – never text or drafts */
    context: text('context'),
    usedAt: ts('used_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.targetId] }), index('user_recent_user_idx').on(t.userId, t.usedAt)],
);
