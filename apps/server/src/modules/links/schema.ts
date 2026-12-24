import { sql } from 'drizzle-orm';
import { foreignKey, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { RoleTargetKind } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectContact } from '../people/schema.js';
import { customField } from '../fields/schema.js';

/**
 * Audit F10: Verknüpfung zweier Inhalte im selben Projekt (Aufgabe, Seite, Datei, Thema). Ungerichtet – gespeichert in
 * fester Reihenfolge (`a` < `b` nach „Art:ID“), damit jedes Paar nur einmal vorkommt. Ohne Fremdschlüssel auf die
 * Inhalte (mehrere Arten); gelesen wird nur, was es noch gibt und was die Person sieht. Datei ↔ Aufgabe: `file_link`.
 */
/** ADR 0115: Bedeutung einer Herkunft (vom Anlass aus gelesen) */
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
    /** Projektinsel W11: welches Ende der Anlass war („Entstanden aus“) – null = einfach verknüpft */
    origin: text('origin').$type<'a' | 'b'>(),
    /** Nachprüfung 0.111 (ADR 0115): fachliche Bedeutung einer Herkunft – „nächster Schritt“, „Vorbereitung“ */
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
 * ADR 0135 (Briefing Paket D): Kontextrolle einer Person an einem Anlass – typisierte Ergänzung zu `content_link`
 * (Kontakt ↔ Anlass), ohne `origin`/`meaning` zu überladen. Mehrere Rollen je Paar mit eigener ID und Version; dieselbe
 * Bezeichnung zweimal am selben Paar gibt es nicht. `contact_id` null = offene Rolle (aus einer Vorlage). Beschreibend:
 * keine Rechte, kein Konto, keine Einladung. Kontakt gelöscht → seine Rollen gehen mit.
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
    /** ADR 0238: Rolle gehört zu einem Kontaktfeld (Name = Feldname; Feld gelöscht → Rolle weg) */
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
