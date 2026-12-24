import { jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { workspace } from '../workspaces/schema.js';

/**
 * ADR 0273: one row per imported package (KaBa project export). `export_id` is unique per project, so importing the
 * same package twice is refused instead of creating duplicates (contract test P5). No content, only counts.
 */
export const taskImportSource = pgTable(
  'task_import_source',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    source: text('source').$type<'kaba'>().notNull(),
    exportId: uuid('export_id').notNull(),
    importedBy: text('imported_by').references(() => user.id, { onDelete: 'set null' }),
    counts: jsonb('counts').$type<Record<string, number>>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('task_import_source_export_idx').on(t.projectId, t.exportId)],
);
