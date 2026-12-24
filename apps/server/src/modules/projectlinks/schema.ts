import { boolean, date, foreignKey, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { GuestAccess, GuestChoice } from '@werft/domain';
import { ts } from '../../platform/db/types.js';
import { user } from '../../platform/db/authSchema.js';
import { project } from '../projects/schema.js';

/**
 * Approval 0.58 N01 (ADR 0055): whole project by link. Searches are made via the SHA-256 hash; the token is
 * encrypted (like sharing links) so that the project management can copy the link again. Retracted links remain
 * as a history.
 */
export const projectLink = pgTable(
  'project_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    label: text('label').notNull().default(''),
    access: text('access').$type<GuestAccess>().notNull(),
    /** ADR 0235: whole project (setting) or only `areaIds` including sub-areas */
    wholeProject: boolean('whole_project').notNull().default(true),
    areaIds: uuid('area_ids').array().notNull().default([]),
    /** ADR 0235: shared tools (zero = all guests are allowed to see); tasks always */
    tools: text('tools').array().$type<GuestChoice[]>(),
    tokenHash: text('token_hash').notNull(),
    tokenSealed: text('token_sealed').notNull(),
    /** scrypt (salt:hash), zero = without password */
    passwordHash: text('password_hash'),
    /** Last valid day (including) */
    expiresOn: date('expires_on', { mode: 'string' }),
    createdBy: text('created_by'),
    createdAt: ts('created_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
    lastUsedAt: ts('last_used_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('project_link_token_idx').on(t.tokenHash),
    index('project_link_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Link guest: easy account (line in `user` with address under LINK_GUEST_DOMAIN, without password), created at
 * the first opening, tied to exactly one link. The rights are the guest membership in the project
 * (`project_member`); revocation of the link terminates membership and sessions.
 */
export const linkGuest = pgTable(
  'link_guest',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    linkId: uuid('link_id')
      .notNull()
      .references(() => projectLink.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('link_guest_link_idx').on(t.linkId)],
);
