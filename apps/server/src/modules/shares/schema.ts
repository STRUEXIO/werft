import { boolean, date, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { JournalShareScope, TaskShareScope, MaterialShareScope } from '@werft/contracts';
import type { ShareKind } from '@werft/domain';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Freigabelinks (P20, ADR 0023). Gesucht wird über den SHA-256-Hash; das Token selbst liegt verschlüsselt
 * (AES-GCM, Schlüssel aus WERFT_SECRET), damit Mitglieder den Link später erneut kopieren können. Ein aktiver Link je
 * Inhalt; zurückgezogene bleiben mit ihrem Protokoll stehen.
 */
export const shareLink = pgTable(
  'share_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    kind: text('kind').$type<ShareKind>().notNull(),
    targetId: uuid('target_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenSealed: text('token_sealed').notNull(),
    /** scrypt (Salz:Hash), null = ohne Passwort */
    passwordHash: text('password_hash'),
    /** P22: Seite über den Link mitschreiben */
    edit: boolean('edit').notNull().default(false),
    taskScope: jsonb('task_scope').$type<TaskShareScope>(),
    materialScope: jsonb('material_scope').$type<MaterialShareScope>(),
    /** ADR 0214: Journal – Umfang; Ziel ist Projekt oder Bereich, mehrere aktive Links je Ziel */
    journalScope: jsonb('journal_scope').$type<JournalShareScope>(),
    label: text('label'),
    version: integer('version').notNull().default(1),
    expiresOn: date('expires_on', { mode: 'string' }),
    createdBy: text('created_by'),
    createdAt: ts('created_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
    accessCount: integer('access_count').notNull().default(0),
    lastAccessAt: ts('last_access_at'),
  },
  (t) => [
    uniqueIndex('share_link_token_idx').on(t.tokenHash),
    index('share_link_target_idx').on(t.targetId),
    index('share_link_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Protokoll: nur Zeitpunkt und Art – keine Adressen, keine Geräte */
export const shareAccess = pgTable(
  'share_access',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    linkId: uuid('link_id')
      .notNull()
      .references(() => shareLink.id, { onDelete: 'cascade' }),
    at: ts('at').notNull().defaultNow(),
    result: text('result').$type<'view' | 'download' | 'denied' | 'edit' | 'upload'>().notNull(),
    /** P22: angegebener Name beim Mitschreiben */
    name: text('name'),
  },
  (t) => [index('share_access_link_idx').on(t.linkId, t.at)],
);
