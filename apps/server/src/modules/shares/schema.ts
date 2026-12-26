import { boolean, date, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { JournalShareScope, TaskShareScope, MaterialShareScope } from '@werft/contracts';
import type { ShareKind } from '@werft/domain';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Share links (P20, ADR 0023) are searched via the SHA-256 hash; the token itself is encrypted (AES-GCM, key
 * from WERFT_SECRET) so that members can copy the link again later.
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
    /** scrypt (salt:hash), zero = without password */
    passwordHash: text('password_hash'),
    /** P22: Co-write the page via the link */
    edit: boolean('edit').notNull().default(false),
    taskScope: jsonb('task_scope').$type<TaskShareScope>(),
    materialScope: jsonb('material_scope').$type<MaterialShareScope>(),
    /** Null follows the current file version; otherwise keep serving this specific version. */
    fileVersionId: uuid('file_version_id'),
    /** ADR 0214: Journal – Scope; target is project or area, several active links per target */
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

/** Protocol: time and type only – no addresses, no devices */
export const shareAccess = pgTable(
  'share_access',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    linkId: uuid('link_id')
      .notNull()
      .references(() => shareLink.id, { onDelete: 'cascade' }),
    at: ts('at').notNull().defaultNow(),
    result: text('result').$type<'view' | 'download' | 'denied' | 'edit' | 'upload'>().notNull(),
    /** P22: Name given when transcripted */
    name: text('name'),
  },
  (t) => [index('share_access_link_idx').on(t.linkId, t.at)],
);
