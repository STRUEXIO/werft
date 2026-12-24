import { boolean, date, foreignKey, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { LobbyLayout } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { workspace } from '../workspaces/schema.js';

/** ADR 0332: eigene Anordnung der Lobby je Person und Arbeitsgruppe */
export const lobbyLayout = pgTable(
  'lobby_layout',
  {
    userId: text('user_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    layout: jsonb('layout').$type<LobbyLayout>().notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workspaceId] }),
    foreignKey({ columns: [t.userId], foreignColumns: [user.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId], foreignColumns: [workspace.id] }).onDelete('cascade'),
  ],
);

/** ADR 0332: Begrüßung einmal am Tag je Person, Arbeitsgruppe und Sprache */
export const lobbyGreeting = pgTable(
  'lobby_greeting',
  {
    userId: text('user_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    lang: text('lang').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    text: text('text').notNull(),
    ai: boolean('ai').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workspaceId, t.lang] }),
    foreignKey({ columns: [t.userId], foreignColumns: [user.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId], foreignColumns: [workspace.id] }).onDelete('cascade'),
  ],
);

/** ADR 0333: gemeinsamer Notizzettel je Arbeitsgruppe (Mitglieder, keine Gäste) */
export const lobbyNote = pgTable(
  'lobby_note',
  {
    workspaceId: uuid('workspace_id').primaryKey(),
    text: text('text').notNull().default(''),
    version: integer('version').notNull().default(1),
    updatedBy: text('updated_by'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId], foreignColumns: [workspace.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.updatedBy], foreignColumns: [user.id] }).onDelete('set null'),
  ],
);
