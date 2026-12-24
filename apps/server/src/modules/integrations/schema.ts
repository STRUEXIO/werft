import { bigint, boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/** Integrationen (G12, ADR 0095): persönliche API-Zugänge (nur Prüfsumme) und Webhooks je Projekt */
export const apiToken = pgTable(
  'api_token',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    /** SHA-256 des Geheimnisses (hex) */
    hash: text('hash').notNull(),
    scope: text('scope').$type<'read' | 'write'>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [uniqueIndex('api_token_hash_idx').on(t.hash), index('api_token_user_idx').on(t.userId)],
);

export const projectWebhook = pgTable(
  'project_webhook',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    url: text('url').notNull(),
    /** Signaturschlüssel, verschlüsselt mit WERFT_SECRET */
    secretSealed: text('secret_sealed').notNull(),
    groups: text('groups').array().notNull(),
    /** F10 (ADR 0290): 'werft' (signed JSON) or 'teams' (message card in a Teams channel) */
    format: text('format').$type<'werft' | 'teams' | 'gchat' | 'slack'>().notNull().default('werft'),
    /** F10 (ADR 0291): created by the workspace channel – the workspace keeps address and kinds, the project lead can pause */
    managed: boolean('managed').notNull().default(false),
    active: boolean('active').notNull().default(true),
    /** zuletzt zugestellte Ereignisnummer (seq) des Projekts */
    cursor: bigint('cursor', { mode: 'number' }).notNull().default(0),
    failingSince: ts('failing_since'),
    nextAttemptAt: ts('next_attempt_at'),
    stoppedAt: ts('stopped_at'),
    lastDeliveryAt: ts('last_delivery_at'),
    /** letzte Zustellungen (höchstens 10) – Status, Fehlertext, Art */
    deliveries: jsonb('deliveries').$type<{ at: string; type: string; status: number | null; ok: boolean; error: string | null }[]>().notNull().default([]),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('project_webhook_project_idx').on(t.projectId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);
