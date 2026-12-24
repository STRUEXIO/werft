import { z } from 'zod';
import { SERIES_MAX, SERIES_MONTHLY, SERIES_UNITS, TIME_PATTERN, isTimeZone, onlineUrl } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Termine & Ablauf, Stufe 1 (W3, ADR 0072) ---------- */

/** Entwurf (ohne Zeit) · geplant · abgesagt – abgeleitet, nie frei gesetzt */
/** ADR 0101: `completed` = als durchgeführt festgehalten */
export type EventState = 'draft' | 'scheduled' | 'cancelled' | 'completed';
/** ADR 0101: Antwort auf eine Beteiligung (offen = noch nicht geantwortet) */
export const ATTENDEE_RESPONSES = ['open', 'yes', 'maybe', 'no'] as const;
export type AttendeeResponse = (typeof ATTENDEE_RESPONSES)[number];
export interface EventAttendeeDto {
  userId: string;
  /** Funktion beim Termin (getrennt von der Antwort) */
  role: string | null;
  response: AttendeeResponse;
  respondedAt: string | null;
}
export const EVENT_TITLE_MAX = 200;

const timeSchema = z.string().regex(TIME_PATTERN, 'Uhrzeit als HH:MM');
const zoneSchema = z.string().max(64).refine(isTimeZone, 'Unbekannte Zeitzone');

/**
 * Zeitangabe eines Termins. Ganztägig: Kalendertage (Ende einschließlich, leer = eintägig). Mit Uhrzeit: Ortszeit in
 * `timeZone` (Vorgabe: Zone der Installation); `pick` entscheidet bei doppelter Uhrzeit zur Zeitumstellung.
 */
export const eventWhenSchema = z.discriminatedUnion('allDay', [
  z.object({ allDay: z.literal(true), startDay: daySchema, endDay: daySchema.nullable().optional() }),
  z.object({
    allDay: z.literal(false),
    startDay: daySchema,
    startTime: timeSchema,
    endDay: daySchema.nullable().optional(),
    endTime: timeSchema,
    timeZone: zoneSchema.optional(),
    pick: z.enum(['earlier', 'later']).optional(),
  }),
]);
export type EventWhen = z.infer<typeof eventWhenSchema>;

/** Programmpunkt (W3 Stufe 2, ADR 0076): Ablauf innerhalb eines Termins – Uhrzeit optional, Reihenfolge wie angelegt */
export const EVENT_AGENDA_MAX = 30;
export const eventAgendaItemSchema = z.object({
  id: z.string().min(1).max(40),
  time: timeSchema.nullable(),
  title: z.string().trim().min(1, 'Bitte einen Programmpunkt angeben').max(200),
});
export type EventAgendaItem = z.infer<typeof eventAgendaItemSchema>;

const fields = {
  /** ADR 0080: Plätze (null = unbegrenzt) */
  capacity: z.number().int().min(1).max(10000).nullable(),
  agenda: z.array(eventAgendaItemSchema).max(EVENT_AGENDA_MAX, `Höchstens ${EVENT_AGENDA_MAX} Programmpunkte`),
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(EVENT_TITLE_MAX),
  location: z.string().trim().max(500).nullable(),
  /** ADR 0231: Online-Teilnahme (nur http/https), getrennt vom Ort – beides zusammen = hybrid */
  onlineUrl: z.string().trim().max(2000).refine((v) => !!onlineUrl(v), 'Bitte einen vollständigen Link (https://…) angeben').nullable(),
  notes: z.string().trim().max(5000).nullable(),
  responsibleIds: z.array(z.string().min(1).max(100)).max(20),
};

/** Terminserie (ADR 0079): Einheit, Abstand und Ende (Tag oder Anzahl) – höchstens 60 Termine, zwei Jahre */
export const eventSeriesSchema = z
  .object({ unit: z.enum(SERIES_UNITS), interval: z.number().int().min(1).max(12), until: daySchema.nullable().optional(), count: z.number().int().min(2).max(SERIES_MAX).nullable().optional(), by: z.enum(SERIES_MONTHLY).nullable().optional() })
  .refine((x) => !!x.until || !!x.count, { message: 'Bitte ein Ende angeben (Tag oder Anzahl).', path: ['until'] })
  .refine((x) => !x.by || x.by === 'day' || x.unit === 'month', { message: 'Wochentag im Monat gibt es nur bei „monatlich“.', path: ['by'] });
export type EventSeries = z.infer<typeof eventSeriesSchema>;
/** Wirkung einer Änderung in einer Serie: nur dieser Termin oder dieser und alle folgenden */
export const SERIES_SCOPES = ['one', 'following'] as const;

export const createEventInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: fields.title,
  areaId: uuidSchema.nullable().optional(),
  when: eventWhenSchema.nullable().optional(),
  location: fields.location.optional(),
  onlineUrl: fields.onlineUrl.optional(),
  notes: fields.notes.optional(),
  responsibleIds: fields.responsibleIds.optional(),
  series: eventSeriesSchema.optional(),
});
export const updateEventInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ ...fields, when: eventWhenSchema.nullable() }),
  scope: z.enum(SERIES_SCOPES).default('one'),
  /** ADR 0089: verknüpfte Buchungen und Einsätze mitverschieben (`move`) oder lassen (`keep`, Vorgabe) */
  linked: z.enum(['move', 'keep']).default('keep'),
  /**
   * Briefing Arbeitsalltag B1.4: bei `move` diese Buchungen/Einsätze bewusst am alten Zeitpunkt lassen (z. B. weil die
   * Ressource am neuen Tag belegt ist). Sie gelten danach als offene Umplanung (`linkedOff`).
   */
  keepLinked: z.array(z.string().uuid()).max(200).default([]),
});
/** Vorschau der Buchungsfolgen vor dem Verschieben */
export const movePreviewInput = z.object({ when: eventWhenSchema, scope: z.enum(SERIES_SCOPES).default('one') });
export interface LinkedMoveDto {
  kind: 'booking' | 'shift';
  id: string;
  title: string;
  from: string;
  to: string;
  conflict: string | null;
  /** B1.4: bleibt bewusst am alten Zeitpunkt */
  kept?: boolean;
}
/** ADR 0114: gebundene Aufgabe in der Vorschau des Verschiebens */
export interface BoundTaskMove {
  taskId: string;
  title: string;
  from: string | null;
  to: string;
}
export const cancelEventInput = z.object({ opId: opIdSchema, reason: z.string().trim().max(500).nullable().optional(), cancelled: z.boolean().default(true), scope: z.enum(SERIES_SCOPES).default('one') });
export const eventAreaInput = z.object({ opId: opIdSchema, areaId: uuidSchema.nullable() });
/** ADR 0101: Beteiligte ergänzen/ändern (Funktion) bzw. entfernen – nur Projektmitglieder, die den Termin sehen */
export const eventAttendeesInput = z.object({
  opId: opIdSchema,
  set: z.array(z.object({ userId: z.string().min(1).max(100), role: z.string().trim().max(60).nullable().optional() })).max(100).default([]),
  remove: z.array(z.string().min(1).max(100)).max(100).default([]),
});
/** Eigene Antwort (nur wer beteiligt ist) */
export const eventResponseInput = z.object({ opId: opIdSchema, response: z.enum(['yes', 'maybe', 'no']) });
/** Als durchgeführt festhalten bzw. zurücknehmen */
export const eventCompleteInput = z.object({ opId: opIdSchema, completed: z.boolean() });
/** Vorbereitung: Aufgabe aus dem Termin (Herkunft „Entstanden aus“), optional mit Frist relativ zum Termin */
export const eventTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), /** ADR 0114: Frist wandert mit dem Termin (Vorgabe) oder bleibt fest */ bind: z.boolean().optional(), unit: z.enum(['days', 'workdays']).optional(), daysBefore: z.number().int().min(0).max(365).optional() });

export interface ProjectEventDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  state: EventState;
  allDay: boolean;
  /** Kalendertage (ganztägig: einschließlich; mit Uhrzeit: Ortszeit in `timeZone`) */
  startDay: string | null;
  endDay: string | null;
  /** nur mit Uhrzeit: Ortszeit und Zeitpunkte */
  startTime: string | null;
  endTime: string | null;
  startAt: string | null;
  endAt: string | null;
  timeZone: string;
  location: string | null;
  /** ADR 0231: Link zur Online-Teilnahme (Teams, Zoom …) */
  onlineUrl: string | null;
  notes: string | null;
  responsibleIds: string[];
  /** Programmpunkte (ADR 0076) */
  agenda: EventAgendaItem[];
  /** ADR 0079: Serie (alle Termine teilen `seriesId`), Platz in der Serie (1 = erster) und Gesamtzahl */
  series: { id: string; index: number; count: number; rule: EventSeries } | null;
  /** beim Anlegen einer Serie ausgelassene Tage (Uhrzeit gibt es dort wegen der Zeitumstellung nicht) */
  skipped?: string[];
  /** ADR 0080: Plätze und Belegung (nur Zahlen) */
  capacity: number | null;
  seats: { confirmed: number; requested: number; waitlist: number };
  /**
   * B1.4/B1-B: Zahl der Buchungen und Einsätze, die nicht in die Tage des Termins fallen (offene Umplanung). Nur für
   * Planende, sonst nicht gesetzt; beim Lesen berechnet, nie gespeichert.
   */
  linkedOff?: number;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** ADR 0101: durchgeführt (wann, von wem) */
  completedAt: string | null;
  completedBy: string | null;
  /** ADR 0101: Beteiligte Projektmitglieder mit Funktion und Antwort */
  attendees: EventAttendeeDto[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export interface EventListDto {
  items: ProjectEventDto[];
  /** Vorgabe-Zone für neue Termine */
  timeZone: string;
}
