import { foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Automationen (G02, ADR 0066): Regel = Rezept + Parameter + Zustand; handelt im Namen der Projektleitung, die sie
 * eingerichtet hat (`owner_id`) – deren Rechte werden bei JEDEM Lauf neu geprüft. Jede Änderung erhöht `version`.
 */
export const automationRule = pgTable(
  'automation_rule',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    recipe: text('recipe').notNull(),
    trigger: text('trigger').notNull(),
    name: text('name').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    state: text('state').$type<'active' | 'paused' | 'error'>().notNull().default('active'),
    ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
    problem: text('problem'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('automation_rule_trigger_idx').on(t.projectId, t.trigger, t.state),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Lauf einer Regel: genau einer je Schlüssel (Regel, Fassung, Anlass) – Wiederholungen und Doppelzustellungen wirken
 * nicht doppelt. Ergebnis und verständlicher Grund; keine Inhalte außer Titeln, keine Geheimnisse.
 */
export const automationRun = pgTable(
  'automation_run',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => automationRule.id, { onDelete: 'cascade' }),
    ruleVersion: integer('rule_version').notNull(),
    runKey: text('run_key').notNull(),
    state: text('state').$type<'running' | 'done' | 'skipped' | 'failed'>().notNull(),
    reason: text('reason').notNull().default(''),
    targetKind: text('target_kind'),
    targetId: uuid('target_id'),
    targetTitle: text('target_title'),
    effects: jsonb('effects').$type<string[]>().notNull().default([]),
    depth: integer('depth').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('automation_run_key_idx').on(t.runKey),
    index('automation_run_rule_idx').on(t.ruleId, t.createdAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
