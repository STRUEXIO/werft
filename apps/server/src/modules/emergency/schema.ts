import { foreignKey, index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Protokoll der Notfallzugriffe (Paket P10, ADR 0003/0013): wer als Workspace-Administration ohne Einladung in ein
 * Projekt eingetreten ist, wann und warum. Wird nie geändert oder gelöscht (nur mit dem Projekt).
 */
export const emergencyAccess = pgTable(
  'emergency_access',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    userName: text('user_name').notNull(),
    reason: text('reason').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('emergency_access_ws_idx').on(t.workspaceId, t.createdAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
