import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Companion, GuestField, RegistrationState, SeatingTable } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { projectEvent } from '../schedule/schema.js';
import { workspaceProvider } from '../providers/schema.js';

/**
 * Personen & Teilnahme (ADR 0080). Ein Kontakt ist eine projektbezogene Person – kein Benutzerkonto, keine
 * Mitgliedschaft. Nie automatisch zusammengeführt (gleiche E-Mail = nur Prüfhinweis). Kommt nie in Kopien/Vorlagen.
 */
export const projectContact = pgTable(
  'project_contact',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    organization: text('organization'),
    functionLabel: text('function_label'),
    note: text('note'),
    /** ADR 0250: weitere Kontaktwege und Profilbild (Data-URL, klein) – Personendaten wie der Rest */
    mobile: text('mobile'),
    website: text('website'),
    address: text('address'),
    extraLabel: text('extra_label'),
    extraValue: text('extra_value'),
    photo: text('photo'),
    /** ADR 0351: the contact is this provider of the workspace directory */
    providerId: uuid('provider_id').references(() => workspaceProvider.id, { onDelete: 'set null' }),
    /** Herkunft: Vorgang im Eingang (kein Fremdschlüssel – der Vorgang kann gelöscht werden) */
    sourceIntakeId: uuid('source_intake_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_contact_project_idx').on(t.projectId, t.name),
    index('project_contact_email_idx').on(t.projectId, t.email),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Anmeldung einer Person zu einem Termin – angefragt, bestätigt, Warteliste, abgesagt; Anwesenheit getrennt */
export const eventRegistration = pgTable(
  'event_registration',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => projectEvent.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => projectContact.id, { onDelete: 'cascade' }),
    state: text('state').$type<RegistrationState>().notNull().default('requested'),
    intakeItemId: uuid('intake_item_id'),
    /** Reihenfolge der Warteliste: Zeitpunkt des Eintrags */
    waitlistedAt: ts('waitlisted_at'),
    attended: boolean('attended'),
    attendedAt: ts('attended_at'),
    attendedBy: text('attended_by').references(() => user.id, { onDelete: 'set null' }),
    /** ADR 0343: guest list – menu choice, notes (diet, accessibility), group, companions */
    menu: text('menu').notNull().default(''),
    diet: text('diet').notNull().default(''),
    guestGroup: text('guest_group').notNull().default(''),
    companions: jsonb('companions').$type<Companion[]>().notNull().default([]),
    /** ADR 0349: own guest fields of the event */
    extra: jsonb('extra').$type<Record<string, string | boolean>>().notNull().default({}),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [uniqueIndex('event_registration_once').on(t.eventId, t.contactId), index('event_registration_event_idx').on(t.eventId, t.state)],
);

/**
 * ADR 0343: seating plan of an event – tables, menu choices and who sits where (person key → table). Person data stays
 * on the registrations; this row holds only ids, so it follows the same access as the guest list.
 */
export const eventSeating = pgTable(
  'event_seating',
  {
    eventId: uuid('event_id')
      .primaryKey()
      .references(() => projectEvent.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** ADR 0349: name of the choice („Menü“, „Workshop“ …); `menus` are its options */
    choiceLabel: text('choice_label').notNull().default('Menü'),
    fields: jsonb('fields').$type<GuestField[]>().notNull().default([]),
    menus: jsonb('menus').$type<string[]>().notNull().default([]),
    tables: jsonb('tables').$type<SeatingTable[]>().notNull().default([]),
    places: jsonb('places').$type<Record<string, string>>().notNull().default({}),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);
