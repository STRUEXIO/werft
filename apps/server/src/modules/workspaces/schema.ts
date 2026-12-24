import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { GuestAccess, HolidayRegion, WorkspaceRole } from '@werft/domain';
import type { Policies } from '@werft/contracts';

export interface WorkspaceSettings {
  timeZone?: string;
  holidays?: HolidayRegion;
  /** ADR 0215: Preset “Respond in progress” (missing = instance) */
  commentTaskReply?: boolean;
  /** ADR 0345: industry – the template catalog opens there */
  industry?: string;
  /** F7, ADR 0282: policies of this workspace (false = off; only stricter than the instance) */
  policies?: Policies;
  /** F11 (ADR 0289): capacity planning switched on (effort on tasks, team overview) */
  capacity?: boolean;
  /** F10 (ADR 0291): Teams channel for all projects of the workspace (address of a Teams workflow) */
  teams?: { url: string; groups: string[] } | null;
}

export interface GuestInvitation {
  projects: { projectId: string; access: GuestAccess; wholeProject: boolean; areaIds: string[]; taskIds?: string[]; onlyAssigned?: boolean; ownCreated?: boolean; material?: boolean; tools?: string[] | null; until?: string | null }[];
}
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';

/** Workspace = tenant boundary. Everything technical later carries `workspace_id`. */
export const workspace = pgTable('workspace', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  /** ADR 0102: Time zone (determination for events) and holiday calendar (working days) of the workspace */
  settings: jsonb('settings').$type<WorkspaceSettings>().notNull().default(sql`'{}'::jsonb`),
  version: integer('version').notNull().default(1),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
});

export const workspaceMember = pgTable(
  'workspace_member',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<WorkspaceRole>().notNull(),
    suspended: boolean('suspended').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('workspace_member_user_idx').on(t.userId)],
);

/** Invitations: Tokens are only stored as SHA-256 hash; one open one per workspace and address at most. */
export const invitation = pgTable(
  'invitation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<WorkspaceRole>().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    acceptedBy: text('accepted_by').references(() => user.id, { onDelete: 'set null' }),
    revokedAt: ts('revoked_at'),
    /** Guest invitation (P15): in which projects with which stage and release */
    guest: jsonb('guest').$type<GuestInvitation>(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('invitation_open_idx')
      .on(t.workspaceId, t.email)
      .where(sql`accepted_at is null and revoked_at is null`),
  ],
);
