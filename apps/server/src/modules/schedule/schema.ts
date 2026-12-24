import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { EventAgendaItem, EventAnchorRule, EventSeries } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Termine & Ablauf, Stufe 1 (W3, ADR 0072): echte Ereignisse (Besprechung, Workshop, Messetag) – keine Aufgaben.
 * Ohne Zeit ist ein Termin ein Entwurf (im Kalender kein Platzhalter). Ganztägig: Kalendertage `start_day`/`end_day`
 * (einschließlich, nie in 24-h-Dauern umgerechnet). Mit Uhrzeit: Zeitpunkte `start_at`/`end_at` plus IANA-Zone, in der
 * die Uhrzeit gemeint ist. Absagen hält den Termin nachvollziehbar fest (`cancelled_at`), Löschen gibt es nur für Entwürfe.
 */
export const projectEvent = pgTable(
  'project_event',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Bereich (null = „Allgemein“) – Sichtbarkeit wie andere Inhalte */
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    allDay: boolean('all_day').notNull().default(true),
    startDay: date('start_day', { mode: 'string' }),
    endDay: date('end_day', { mode: 'string' }),
    startAt: ts('start_at'),
    endAt: ts('end_at'),
    timeZone: text('time_zone').notNull(),
    location: text('location'),
    /** ADR 0231: Link zur Online-Teilnahme (getrennt vom Ort; beides = hybrid) */
    onlineUrl: text('online_url'),
    notes: text('notes'),
    responsibleIds: text('responsible_ids').array().notNull().default([]),
    /** ADR 0076: Programmpunkte (Ablauf) – nur innerhalb des Termins, keine eigenen Rechte */
    agenda: jsonb('agenda').$type<EventAgendaItem[]>().notNull().default([]),
    /** ADR 0074: Termin aus einer Vorlage – Tage relativ zu Stichtagen (wandert mit, solange nicht von Hand verschoben) */
    anchorRule: jsonb('anchor_rule').$type<EventAnchorRule>(),
    /** ADR 0079: Serie – jeder Termin ist ein eigener Datensatz; gemeinsam sind Kennung, Regel und Anzahl */
    seriesId: uuid('series_id'),
    seriesIndex: integer('series_index'),
    seriesCount: integer('series_count'),
    seriesRule: jsonb('series_rule').$type<EventSeries>(),
    /** ADR 0080: Plätze (null = unbegrenzt) */
    capacity: integer('capacity'),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** ADR 0101: als durchgeführt festgehalten (wer, wann) – nur vergangene, nicht abgesagte Termine */
    completedAt: ts('completed_at'),
    completedBy: text('completed_by').references(() => user.id, { onDelete: 'set null' }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_event_project_idx').on(t.projectId, t.startDay),
    index('project_event_at_idx').on(t.projectId, t.startAt),
    index('project_event_series_idx').on(t.seriesId, t.seriesIndex),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0101: Beteiligung an einem Termin – Projektmitglieder (nie Gäste) mit Funktion und eigenem Antwortstatus.
 * Teilnahme macht niemanden zum Projektmitglied; externe Teilnehmende führt „Personen & Teilnahme“ (ADR 0080).
 */
export const eventAttendee = pgTable(
  'event_attendee',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => projectEvent.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Funktion beim Termin (z. B. „Moderation“, „Protokoll“) – getrennt von der Antwort */
    role: text('role'),
    response: text('response').$type<'open' | 'yes' | 'maybe' | 'no'>().notNull().default('open'),
    respondedAt: ts('responded_at'),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('event_attendee_user_idx').on(t.userId), index('event_attendee_project_idx').on(t.projectId)],
);
