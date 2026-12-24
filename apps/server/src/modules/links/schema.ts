import { sql } from 'drizzle-orm';
import { foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { RoleTargetKind } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectContact } from '../people/schema.js';
import { customField } from '../fields/schema.js';

/**
 * Audit F10: Linking two contents in the same project (task, page, file, topic). Undirected – stored in fixed
 * order (`a` < `b` according to "Type:ID") so that each pair occurs only once. Without foreign keys to the
 * contents (several types); only what is left and what the person sees is read. File ↔ Task: `file_link`.
 */
/** ADR 0115: Meaning of an Origin (read from the occasion) */
export type LinkMeaning = 'next' | 'prep';

export const contentLink = pgTable(
  'content_link',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    aKind: text('a_kind').$type<'task' | 'page' | 'file' | 'topic' | 'intake' | 'event' | 'decision' | 'goal' | 'risk' | 'budget' | 'contact' | 'shift' | 'folder' | 'journal' | 'comment' | 'approval'>().notNull(),
    aId: uuid('a_id').notNull(),
    bKind: text('b_kind').$type<'task' | 'page' | 'file' | 'topic' | 'intake' | 'event' | 'decision' | 'goal' | 'risk' | 'budget' | 'contact' | 'shift' | 'folder' | 'journal' | 'comment' | 'approval'>().notNull(),
    bId: uuid('b_id').notNull(),
    /** Project Island W11: which end of the event was ("Originated from") – zero = simply linked */
    origin: text('origin').$type<'a' | 'b'>(),
    /** Review 0.111 (ADR 0115): technical significance of an origin – “next step”, “preparation” */
    meaning: text('meaning').$type<LinkMeaning>(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.aKind, t.aId, t.bKind, t.bId] }),
    index('content_link_a_idx').on(t.aId),
    index('content_link_b_idx').on(t.bId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0135 (briefing package D): Context role of a person at an event – typed addition to `content_link`
 * (contact ↔ event), without overloading `origin`/`meaning`. Multiple roles per pair with their own ID and
 * version; the same designation twice on the same pair does not exist. `contact_id` null = open role (from a
 * template).
 */
export const linkRole = pgTable(
  'link_role',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    contactId: uuid('contact_id').references(() => projectContact.id, { onDelete: 'cascade' }),
    targetKind: text('target_kind').$type<RoleTargetKind>().notNull(),
    targetId: uuid('target_id').notNull(),
    role: text('role').notNull(),
    /** ADR 0238: Role belongs to a contact field (name = field name; field deleted → Role removed) */
    fieldId: uuid('field_id').references(() => customField.id, { onDelete: 'cascade' }),
    contribution: text('contribution'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('link_role_target_idx').on(t.projectId, t.targetId),
    index('link_role_contact_idx').on(t.contactId),
    uniqueIndex('link_role_pair_role_uq').on(t.projectId, t.contactId, t.targetId, sql`lower(${t.role})`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
