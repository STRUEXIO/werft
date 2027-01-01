import { pgTable, primaryKey, text, uuid, boolean, index } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { team } from '../administration/schema.js';
import { workspace } from '../workspaces/schema.js';

/**
 * ADR 0278: SCIM provisioning per workspace. A token acts with the rights of the workspace admin who created it (checked
 * on every request); only the hash is stored.
 */
export const scimToken = pgTable(
  'scim_token',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    groups: boolean('groups').notNull().default(false),
    prefix: text('prefix').notNull(),
    hash: text('hash').notNull().unique(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('scim_token_workspace_idx').on(t.workspaceId)],
);

/** Which members the identity provider manages, with its external id; `createdAccount` = Werft account created by SCIM */
export const scimIdentity = pgTable(
  'scim_identity',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    createdAccount: boolean('created_account').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('scim_identity_external_idx').on(t.workspaceId, t.externalId)],
);

/** Only teams created via the group endpoint may be changed through SCIM. */
export const scimGroup = pgTable('scim_group', {
  teamId: uuid('team_id').primaryKey().references(() => team.id, { onDelete: 'cascade' }),
  externalId: text('external_id'),
});
