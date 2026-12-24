import { boolean, foreignKey, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { FieldKind, PersonSource } from '@werft/domain';
import type { FieldOptionDto } from '@werft/contracts';
import { positionText, ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Eigene Felder je Projekt (P18, ADR 0021). Die Art steht beim Anlegen fest; Auswahlwerte liegen am Feld. Die Werte
 * selbst stehen in `task.fields` (jsonb: Feld-ID → Wert), damit Lesen, Sortieren und Kopieren ohne Zusatztabellen gehen.
 */
export const customField = pgTable(
  'custom_field',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    /** null = überall; sonst nur in diesen Listen. Werte bleiben beim Verschieben erhalten. */
    listIds: jsonb('list_ids').$type<string[] | null>(),
    kind: text('kind').$type<FieldKind>().notNull(),
    /** ADR 0238: nur Personenfelder – Mitglieder (null/„members“), Kontakte oder beides */
    source: text('source').$type<PersonSource>(),
    /** ADR 0239: Personenfeld mit mehreren Personen (Wert = Liste) */
    multiple: boolean('multiple').notNull().default(false),
    /** ADR 0239: Wert auf Karten und Zeilen zeigen („Host: Lena Brandt“) */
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
