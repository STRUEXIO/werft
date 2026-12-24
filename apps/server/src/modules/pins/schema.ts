import { foreignKey, index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Audit F07: Pages, files and topics on the project overview – equivalent to attached tasks
 * ()`task.pinned_at`One entry per content; without foreign key to the content (several types) - only what is
 * left and what the person sees is read.
 */
export const projectPin = pgTable(
  'project_pin',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    kind: text('kind').$type<'page' | 'file' | 'topic'>().notNull(),
    targetId: uuid('target_id').notNull(),
    pinnedBy: text('pinned_by').references(() => user.id, { onDelete: 'set null' }),
    pinnedAt: ts('pinned_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.kind, t.targetId] }),
    index('project_pin_target_idx').on(t.targetId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
