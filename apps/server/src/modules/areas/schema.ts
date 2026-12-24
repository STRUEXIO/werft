import { foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from '../../platform/db/authSchema.js';
import { positionText, ts } from '../../platform/db/types.js';
import { project, projectMember } from '../projects/schema.js';

/**
 * Bereiche und Teams (Paket P14, Konzept „Projekte wachsen mit“). Ein Projekt ohne Bereiche zeigt keine
 * Bereichsleiste. Bereiche lassen sich bis zu drei Ebenen schachteln; aufgelöst wird nie mit Inhalt verloren –
 * Inhalt und Unterbereiche wandern eine Ebene nach oben (oder nach „Allgemein“).
 */
export const area = pgTable(
  'area',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => area.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    color: text('color'),
    icon: text('icon').$type<import('@werft/domain').SymbolId>(),
    position: positionText('position').notNull(),
    /** P14 immer 'project'; 'team' kommt mit dem Zugriffsbereich (P15); 'private' = nur `ownerId` (ADR 0210) */
    visibility: text('visibility').$type<'project' | 'team' | 'private'>().notNull().default('project'),
    /** ADR 0210: Besitzer eines privaten Bereichs; ohne Besitzer (Konto gelöscht) sieht ihn niemand */
    ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('area_project_id_idx').on(t.projectId, t.id),
    index('area_parent_idx').on(t.projectId, t.parentId, t.position),
    // ADR 0210: höchstens ein privater Bereich je Person und Projekt
    uniqueIndex('area_private_owner_idx').on(t.projectId, t.ownerId).where(sql`${t.visibility} = 'private'`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Bereichsteam: nur Projektmitglieder; wer das Projekt verlässt, verlässt auch die Teams */
export const areaMember = pgTable(
  'area_member',
  {
    areaId: uuid('area_id')
      .notNull()
      .references(() => area.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').notNull(),
    role: text('role').$type<'lead' | 'member'>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.areaId, t.userId] }),
    index('area_member_user_idx').on(t.projectId, t.userId),
    foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projectMember.projectId, projectMember.userId] }).onDelete('cascade'),
  ],
);

/**
 * Freigaben für Gäste (P15): Bereich samt Unterbereichen. Wird der Bereich aufgelöst, entfällt die Freigabe
 * (sicherer als eine Ebene höher – das wäre mehr, als freigegeben wurde). Wer das Projekt verlässt, verliert sie.
 */
export const projectGrant = pgTable(
  'project_grant',
  {
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').notNull(),
    areaId: uuid('area_id')
      .notNull()
      .references(() => area.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId, t.areaId] }),
    foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projectMember.projectId, projectMember.userId] }).onDelete('cascade'),
  ],
);
