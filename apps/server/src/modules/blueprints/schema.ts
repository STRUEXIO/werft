import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { PlanModule } from '@werft/contracts';
import { workspace } from '../workspaces/schema.js';
import { project } from '../projects/schema.js';
import { ts } from '../../platform/db/types.js';

/** Immutable, explicitly published workspace revisions; private source IDs never leave the service. */
export const planModuleRelease = pgTable('plan_module_release', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  libraryId: uuid('library_id').notNull(),
  sourceProjectId: uuid('source_project_id').references(() => project.id, { onDelete: 'set null' }),
  sourceKey: text('source_key').notNull(),
  number: integer('number').notNull(),
  withdrawn: boolean('withdrawn').notNull().default(false),
  version: integer('version').notNull().default(1),
  definition: jsonb('definition').$type<PlanModule>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [uniqueIndex('plan_module_release_revision_uq').on(t.workspaceId, t.libraryId, t.number), index('plan_module_release_workspace_idx').on(t.workspaceId)]);
