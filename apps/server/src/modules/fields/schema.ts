import { boolean, foreignKey, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { FieldKind, PersonSource } from '@werft/domain';
import type { FieldOptionDto } from '@werft/contracts';
import { positionText, ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Own fields per project (P18), ADR 0021: The species is fixed at creation; selection values are on the field
 * `task.fields` (jsonb: field ID → value) so that reading, sorting and copying go without additional tables.
 */
export const customField = pgTable(
  'custom_field',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    /** zero = everywhere; otherwise only in these lists. Values are retained when moved. */
    listIds: jsonb('list_ids').$type<string[] | null>(),
    kind: text('kind').$type<FieldKind>().notNull(),
    /** ADR 0238: only person fields – members (null/“members”), contacts or both */
    source: text('source').$type<PersonSource>(),
    /** ADR 0239: Person field with several persons (value = list) */
    multiple: boolean('multiple').notNull().default(false),
    /** ADR 0239: Show value on cards and lines (“Host: Lena Brandt”) */
    showOnCard: boolean('show_on_card').notNull().default(false),
    options: jsonb('options').$type<FieldOptionDto[]>().notNull().default(sql`'[]'::jsonb`),
    position: positionText('position').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('custom_field_project_id_idx').on(t.projectId, t.id),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
