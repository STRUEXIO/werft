import { foreignKey, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ts } from '../../platform/db/types.js';
import { projectMember } from '../projects/schema.js';

/**
 * Personal calendar subscription (P16): one secret address per person and per project, stored only as a SHA-256
 * hash, and if you leave the project, you lose the subscription (foreign key); re-creating will invalidate the
 * old address.
 */
export const calendarFeed = pgTable(
  'calendar_feed',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('calendar_feed_token_idx').on(t.tokenHash),
    uniqueIndex('calendar_feed_member_idx').on(t.projectId, t.userId),
    index('calendar_feed_user_idx').on(t.userId),
    foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projectMember.projectId, projectMember.userId] }).onDelete('cascade'),
  ],
);
