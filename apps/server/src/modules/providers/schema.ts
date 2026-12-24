import { date, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { ProviderExperience } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { workspace } from '../workspaces/schema.js';

/**
 * ADR 0348: service providers of a workspace (caterer, DJ, rental, trades) – company contact data, contract note and
 * experiences from projects. Members read and write; guests never see it.
 */
export const workspaceProvider = pgTable(
  'workspace_provider',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    trade: text('trade').notNull().default(''),
    contactName: text('contact_name').notNull().default(''),
    email: text('email').notNull().default(''),
    phone: text('phone').notNull().default(''),
    website: text('website').notNull().default(''),
    address: text('address').notNull().default(''),
    notes: text('notes').notNull().default(''),
    contractUntil: date('contract_until', { mode: 'string' }),
    contractNote: text('contract_note').notNull().default(''),
    logo: text('logo'),
    experiences: jsonb('experiences').$type<(ProviderExperience & { authorId: string | null; projectId: string | null })[]>().notNull().default([]),
    archivedAt: ts('archived_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('workspace_provider_ws_idx').on(t.workspaceId, t.name)],
);
