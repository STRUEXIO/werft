import { foreignKey, index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Audit F07: Seiten, Dateien und Themen an der Projektübersicht – gleichwertig mit angehefteten Aufgaben
 * (`task.pinned_at`). Ein Eintrag je Inhalt; ohne Fremdschlüssel auf den Inhalt (mehrere Arten) – gelesen wird nur,
 * was es noch gibt und was die Person sieht.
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
