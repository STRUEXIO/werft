import { z } from 'zod';
import { SERIES_MAX, SERIES_MONTHLY, SERIES_UNITS, TIME_PATTERN, isTimeZone, onlineUrl } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Dates & Expiration, Level 1 (W3), ADR 0072 ---------- */

/** Draft (without time) · Planned · Cancelled – Derived, never released */
/** ADR 0101: `completed` = held as executed */
export type EventState = 'draft' | 'scheduled' | 'cancelled' | 'completed';
/** ADR 0101: Response to a participation (open = not yet answered) */
export const ATTENDEE_RESPONSES = ['open', 'yes', 'maybe', 'no'] as const;
export type AttendeeResponse = (typeof ATTENDEE_RESPONSES)[number];
export interface EventAttendeeDto {
  userId: string;
  /** Function at the event (separate from the answer) */
  role: string | null;
  response: AttendeeResponse;
  respondedAt: string | null;
}
export const EVENT_TITLE_MAX = 200;

const timeSchema = z.string().regex(TIME_PATTERN, 'Uhrzeit als HH:MM');
const zoneSchema = z.string().max(64).refine(isTimeZone, 'Unbekannte Zeitzone');

/**
 * Time of event: full day: calendar days (end inclusive, blank = one day); with time: local time in `timeZone`
 * (default: zone of installation); `pick` decides when the time is doubled.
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

/** Program point (W3 Level 2, ADR 0076): Expiration within an event – time optional, order as created */
export const EVENT_AGENDA_MAX = 30;
export const eventAgendaItemSchema = z.object({
  id: z.string().min(1).max(40),
  time: timeSchema.nullable(),
  title: z.string().trim().min(1, 'Bitte einen Programmpunkt angeben').max(200),
});
export type EventAgendaItem = z.infer<typeof eventAgendaItemSchema>;

const fields = {
  /** ADR 0080: Places (zero = unlimited) */
  capacity: z.number().int().min(1).max(10000).nullable(),
  agenda: z.array(eventAgendaItemSchema).max(EVENT_AGENDA_MAX, `Höchstens ${EVENT_AGENDA_MAX} Programmpunkte`),
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(EVENT_TITLE_MAX),
  location: z.string().trim().max(500).nullable(),
  /** ADR 0231: Online participation (https only), separate from location – both together = hybrid */
  onlineUrl: z.string().trim().max(2000).refine((v) => !!onlineUrl(v), 'Bitte einen vollständigen Link (https://…) angeben').nullable(),
  notes: z.string().trim().max(5000).nullable(),
  responsibleIds: z.array(z.string().min(1).max(100)).max(20),
};

/** Event series (ADR 0079): Unit, distance and end (day or number) – maximum 60 dates, two years */
export const eventSeriesSchema = z
  .object({ unit: z.enum(SERIES_UNITS), interval: z.number().int().min(1).max(12), until: daySchema.nullable().optional(), count: z.number().int().min(2).max(SERIES_MAX).nullable().optional(), by: z.enum(SERIES_MONTHLY).nullable().optional() })
  .refine((x) => !!x.until || !!x.count, { message: 'Bitte ein Ende angeben (Tag oder Anzahl).', path: ['until'] })
  .refine((x) => !x.by || x.by === 'day' || x.unit === 'month', { message: 'Wochentag im Monat gibt es nur bei „monatlich“.', path: ['by'] });
export type EventSeries = z.infer<typeof eventSeriesSchema>;
/** Effect of a change in a series: only this date or this and all the following */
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
  /** ADR 0089: move linked bookings and assignments ()`move`) or leave (`keep`, Specification */
  linked: z.enum(['move', 'keep']).default('keep'),
  /**
   * Briefing Working Day B1.4: at `move` Leave these bookings/assignments deliberately at the old time (e.g.
   * because the resource is occupied on the new day)`linkedOff`.
   */
  keepLinked: z.array(z.string().uuid()).max(200).default([]),
});
/** Preview of the booking sequences before moving */
export const movePreviewInput = z.object({ when: eventWhenSchema, scope: z.enum(SERIES_SCOPES).default('one') });
export interface LinkedMoveDto {
  kind: 'booking' | 'shift';
  id: string;
  title: string;
  from: string;
  to: string;
  conflict: string | null;
  /** B1.4: Remains aware of the old time */
  kept?: boolean;
}
/** ADR 0114: tied task in the preview of moving */
export interface BoundTaskMove {
  taskId: string;
  title: string;
  from: string | null;
  to: string;
}
export const cancelEventInput = z.object({ opId: opIdSchema, reason: z.string().trim().max(500).nullable().optional(), cancelled: z.boolean().default(true), scope: z.enum(SERIES_SCOPES).default('one') });
export const eventAreaInput = z.object({ opId: opIdSchema, areaId: uuidSchema.nullable() });
/** ADR 0101: Complete/change (function) or remove participants – only project members who see the date */
export const eventAttendeesInput = z.object({
  opId: opIdSchema,
  set: z.array(z.object({ userId: z.string().min(1).max(100), role: z.string().trim().max(60).nullable().optional() })).max(100).default([]),
  remove: z.array(z.string().min(1).max(100)).max(100).default([]),
});
/** Own answer (only who is involved) */
export const eventResponseInput = z.object({ opId: opIdSchema, response: z.enum(['yes', 'maybe', 'no']) });
/** Retaining or withdrawing as carried out */
export const eventCompleteInput = z.object({ opId: opIdSchema, completed: z.boolean() });
/** Preparation: task from the event (origin “Originated from”), optionally with deadline relative to the event */
export const eventTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), /** ADR 0114: Deadline wanders with the deadline (default) or remains fixed */ bind: z.boolean().optional(), unit: z.enum(['days', 'workdays']).optional(), daysBefore: z.number().int().min(0).max(365).optional() });

export interface ProjectEventDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  state: EventState;
  allDay: boolean;
  /** Calendar days (full day: inclusive; with time: local time in `timeZone`) */
  startDay: string | null;
  endDay: string | null;
  /** with time only: local time and times */
  startTime: string | null;
  endTime: string | null;
  startAt: string | null;
  endAt: string | null;
  timeZone: string;
  location: string | null;
  /** ADR 0231: Link to online participation (teams, zoom...) */
  onlineUrl: string | null;
  notes: string | null;
  responsibleIds: string[];
  /** Programme points (ADR 0076) */
  agenda: EventAgendaItem[];
  /** ADR 0079: Series (all dates share `seriesId`), place in the series (1 = first) and total number */
  series: { id: string; index: number; count: number; rule: EventSeries } | null;
  /** omitted days when creating a series (there is no clock time there because of the time change) */
  skipped?: string[];
  /** ADR 0080: Places and occupancy (numbers only) */
  capacity: number | null;
  seats: { confirmed: number; requested: number; waitlist: number };
  /**
   * B1.4/B1-B: Number of bookings and assignments not in the dates of the event (open rescheduling); only for
   * planners, not set otherwise; calculated on reading, never saved.
   */
  linkedOff?: number;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** ADR 0101: performed (when, by whom) */
  completedAt: string | null;
  completedBy: string | null;
  /** ADR 0101: Participating project members with function and response */
  attendees: EventAttendeeDto[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export interface EventListDto {
  items: ProjectEventDto[];
  /** Specification zone for new dates */
  timeZone: string;
}
