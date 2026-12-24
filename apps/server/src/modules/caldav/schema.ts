import { index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { CalDavSettings } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';
import { workspace } from '../workspaces/schema.js';

/**
 * ADR 0370: CalDAV accesses for tasks. One access = one account in a task app with its own app password (only the
 * SHA-256 is stored), bound to one workspace. Projects are chosen per access; leaving a project hides its list at the
 * next sync (rights are checked on every request through the normal routes), deleting the project removes the row.
 */
export const caldavAccess = pgTable(
  'caldav_access',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    /** SHA-256 of the app password (hex) */
    secretHash: text('secret_hash').notNull(),
    scope: text('scope').$type<'read' | 'write'>().notNull(),
    settings: jsonb('settings').$type<CalDavSettings>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
    version: integer('version').notNull().default(0),
  },
  (t) => [uniqueIndex('caldav_access_secret_idx').on(t.secretHash), index('caldav_access_user_idx').on(t.userId)],
);

export const caldavProject = pgTable(
  'caldav_project',
  {
    accessId: uuid('access_id')
      .notNull()
      .references(() => caldavAccess.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.accessId, t.projectId] }), index('caldav_project_project_idx').on(t.projectId)],
);

/**
 * A task created in a task app keeps the address and UID the app chose (RFC 4791 lets the client name the
 * resource). Without such a row a task is served as `<taskId>.ics` with UID `werft-<taskId>@…`.
 */
export const caldavItem = pgTable(
  'caldav_item',
  {
    accessId: uuid('access_id')
      .notNull()
      .references(() => caldavAccess.id, { onDelete: 'cascade' }),
    /** collection name: `myday` or `p-<projectId>` */
    collection: text('collection').notNull(),
    /** resource name inside the collection (without path), e.g. `ABC-123.ics` */
    name: text('name').notNull(),
    uid: text('uid').notNull(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => task.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accessId, t.collection, t.name] }), index('caldav_item_task_idx').on(t.accessId, t.taskId)],
);

/**
 * RFC 6578 sync tokens: the state of a collection (resource name → ETag) at the time the token was handed out. The
 * next `sync-collection` compares it with the current state; unknown or pruned tokens make the client sync fully.
 */
export const caldavSync = pgTable(
  'caldav_sync',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accessId: uuid('access_id')
      .notNull()
      .references(() => caldavAccess.id, { onDelete: 'cascade' }),
    collection: text('collection').notNull(),
    state: jsonb('state').$type<Record<string, string>>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('caldav_sync_access_idx').on(t.accessId, t.collection, t.createdAt)],
);
