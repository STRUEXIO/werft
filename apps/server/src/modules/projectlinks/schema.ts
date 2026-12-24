import { boolean, date, foreignKey, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { GuestAccess, GuestChoice } from '@werft/domain';
import { ts } from '../../platform/db/types.js';
import { user } from '../../platform/db/authSchema.js';
import { project } from '../projects/schema.js';

/**
 * Abnahme 0.58 N01 (ADR 0055): ganzes Projekt per Link. Gesucht wird über den SHA-256-Hash; das Token liegt
 * verschlüsselt (wie Freigabelinks), damit die Projektleitung den Link erneut kopieren kann. Zurückgezogene Links
 * bleiben als Historie stehen.
 */
export const projectLink = pgTable(
  'project_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    label: text('label').notNull().default(''),
    access: text('access').$type<GuestAccess>().notNull(),
    /** ADR 0235: ganzes Projekt (Vorgabe) oder nur `areaIds` samt Unterbereichen */
    wholeProject: boolean('whole_project').notNull().default(true),
    areaIds: uuid('area_ids').array().notNull().default([]),
    /** ADR 0235: freigegebene Werkzeuge (null = alle, die Gäste sehen dürfen); Aufgaben immer */
    tools: text('tools').array().$type<GuestChoice[]>(),
    tokenHash: text('token_hash').notNull(),
    tokenSealed: text('token_sealed').notNull(),
    /** scrypt (Salz:Hash), null = ohne Passwort */
    passwordHash: text('password_hash'),
    /** letzter gültiger Tag (einschließlich) */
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
 * Linkgast: leichtes Konto (Zeile in `user` mit Adresse unter LINK_GUEST_DOMAIN, ohne Passwort), entstanden beim
 * ersten Öffnen, an genau einen Link gebunden. Die Rechte trägt die Gastmitgliedschaft im Projekt (`project_member`);
 * Widerruf des Links beendet Mitgliedschaft und Sitzungen.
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
