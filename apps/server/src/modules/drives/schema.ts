import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid, boolean } from 'drizzle-orm/pg-core';
import type { DriveKind, DriveServiceConfig } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';

/**
 * ADR 0363: external storage services (OneDrive/SharePoint, OpenCloud, Nextcloud, WebDAV). An instance admin sets up a
 * service; `secret` holds the sealed client secret (never in responses).
 */
export const driveService = pgTable('drive_service', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<DriveKind>().notNull(),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  config: jsonb('config').$type<DriveServiceConfig>().notNull(),
  secret: text('secret'),
  /** null = all workspaces */
  workspaceIds: jsonb('workspace_ids').$type<string[] | null>(),
  version: integer('version').notNull().default(1),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export interface DriveRootRef {
  label: string;
  ref: string;
}

/**
 * A connected account: personal (`user_id` set, cascade with the account) or a service account (`user_id` null, set
 * up by an admin, offered to the listed workspaces). `secret` holds the sealed tokens or password, bound to the row id.
 */
export const driveAccount = pgTable(
  'drive_account',
  {
    id: uuid('id').primaryKey(),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => driveService.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    /** stable identity at the service (issuer/subject, tenant/object id, user name) */
    identity: text('identity').notNull(),
    /** display name at the service (address or user name) */
    account: text('account').notNull(),
    method: text('method').$type<'oauth' | 'password' | 'app'>().notNull(),
    secret: text('secret').notNull(),
    state: text('state').$type<'ok' | 'reauth' | 'error'>().notNull().default('ok'),
    error: text('error'),
    roots: jsonb('roots').$type<DriveRootRef[]>().notNull().default([]),
    workspaceIds: jsonb('workspace_ids').$type<string[] | null>(),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('drive_account_user_idx').on(t.userId), index('drive_account_service_idx').on(t.serviceId), uniqueIndex('drive_account_identity_idx').on(t.serviceId, t.identity, t.userId).where(sql`user_id is not null`)],
);

/** Running sign-ins (state → sealed PKCE verifier and purpose), 10 minutes */
export const driveOAuthFlow = pgTable('drive_oauth_flow', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  serviceId: uuid('service_id')
    .notNull()
    .references(() => driveService.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(),
  expiresAt: ts('expires_at').notNull(),
});
