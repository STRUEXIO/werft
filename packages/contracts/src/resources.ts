import { z } from 'zod';
import { TIME_PATTERN } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Ressourcen & Einsätze (W6/G09 Stufe 1, ADR 0083) ---------- */

/**
 * Ressource (Raum, Material, Fahrzeug …) mit Einheiten: 1 = exklusiv, mehr = Mengenressource. Buchungen sind halb
 * offene Zeitintervalle [Beginn, Ende) – bis 12 Uhr kollidiert nicht mit ab 12 Uhr; Puffer der Ressource gilt
 * beidseitig. Bestätigte Buchungen prüft der Server serialisiert; Aufgaben reservieren nichts.
 */
export const RESOURCE_KINDS = ['room', 'material', 'vehicle', 'other'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const BOOKING_STATES = ['requested', 'confirmed', 'cancelled'] as const;
export type BookingState = (typeof BOOKING_STATES)[number];
/** Einsatz: offen (unbesetzt) · zugeteilt (wartet auf Zusage) · zugesagt · abgesagt */
export type ShiftState = 'open' | 'assigned' | 'confirmed' | 'declined';

const timeSchema = z.string().regex(TIME_PATTERN, 'Uhrzeit als HH:MM');
/** Zeitfenster in der Zone der Installation; Ende leer = gleicher Tag */
export const slotSchema = z.object({ startDay: daySchema, startTime: timeSchema, endDay: daySchema.nullable().optional(), endTime: timeSchema, pick: z.enum(['earlier', 'later']).optional() });
export type Slot = z.infer<typeof slotSchema>;

const resourceFields = {
  name: z.string().trim().min(1, 'Bitte die Ressource benennen').max(200),
  kind: z.enum(RESOURCE_KINDS),
  units: z.number().int().min(1).max(10000),
  bufferMinutes: z.number().int().min(0).max(1440),
  note: z.string().trim().max(2000).nullable(),
  archived: z.boolean(),
};
export const createResourceInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  name: resourceFields.name,
  kind: resourceFields.kind.default('room'),
  units: resourceFields.units.default(1),
  bufferMinutes: resourceFields.bufferMinutes.default(0),
  note: resourceFields.note.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateResourceInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(resourceFields) });

const bookingFields = {
  when: slotSchema,
  quantity: z.number().int().min(1).max(10000),
  responsibleId: z.string().min(1).max(100).nullable(),
  eventId: uuidSchema.nullable(),
  note: z.string().trim().max(2000).nullable(),
};
export const createBookingInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  resourceId: uuidSchema,
  when: bookingFields.when,
  quantity: bookingFields.quantity.default(1),
  state: z.enum(['requested', 'confirmed']).default('confirmed'),
  responsibleId: bookingFields.responsibleId.optional(),
  eventId: bookingFields.eventId.optional(),
  note: bookingFields.note.optional(),
});
export const updateBookingInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ ...bookingFields, state: z.enum(BOOKING_STATES) }),
  reason: z.string().trim().max(500).optional(),
});

const shiftFields = {
  title: z.string().trim().min(1, 'Bitte die Aufgabe des Einsatzes nennen').max(200),
  userId: z.string().min(1).max(100).nullable(),
  when: slotSchema,
  location: z.string().trim().max(500).nullable(),
  eventId: uuidSchema.nullable(),
  /** gemeinsame Anweisung (Treffpunkt, Ablauf) – sehen alle Eingeteilten */
  instructions: z.string().trim().max(5000).nullable(),
  material: z.string().trim().max(2000).nullable(),
};
export const createShiftInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: shiftFields.title,
  userId: shiftFields.userId.optional(),
  when: shiftFields.when,
  location: shiftFields.location.optional(),
  eventId: shiftFields.eventId.optional(),
  instructions: shiftFields.instructions.optional(),
  material: shiftFields.material.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateShiftInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(shiftFields) });
export const respondShiftInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), answer: z.enum(['confirmed', 'declined']), note: z.string().trim().max(500).optional() });

export interface SlotDto {
  startAt: string;
  endAt: string;
  /** Ortszeit in `timeZone` */
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  timeZone: string;
}

export interface ResourceDto {
  id: string;
  /** ADR 0096: null = Ressource der Arbeitsgruppe (buchbar aus allen Projekten, verwaltet von der Administration) */
  projectId: string | null;
  areaId: string | null;
  name: string;
  kind: ResourceKind;
  units: number;
  bufferMinutes: number;
  note: string | null;
  archived: boolean;
  version: number;
}

export interface BookingDto extends SlotDto {
  id: string;
  resourceId: string;
  resourceName: string;
  quantity: number;
  state: BookingState;
  responsibleId: string | null;
  eventId: string | null;
  eventTitle: string | null;
  note: string | null;
  cancelReason: string | null;
  version: number;
}

export interface ShiftDto extends SlotDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  userId: string | null;
  userName: string | null;
  state: ShiftState;
  location: string | null;
  eventId: string | null;
  eventTitle: string | null;
  eventCancelled: boolean;
  instructions: string | null;
  material: string | null;
  responseNote: string | null;
  version: number;
}

export interface ResourcesDto {
  /** plant: Leitung/Mitglieder mit „Bearbeiten“ – sonst nur eigene Einsätze */
  planner: boolean;
  resources: ResourceDto[];
  bookings: BookingDto[];
  shifts: ShiftDto[];
  /** ADR 0096: Belegungen gemeinsamer Ressourcen durch andere Projekte – nur Zeit und Menge, nie Projekt oder Anlass */
  busy: BusyDto[];
}

export interface BusyDto extends SlotDto {
  resourceId: string;
  quantity: number;
}

/** ADR 0096: Ressourcen der Arbeitsgruppe (Administration) */
export const createSharedResourceInput = createResourceInput.omit({ areaId: true });
export interface SharedResourceDto extends ResourceDto {
  /** bestätigte Buchungen ab heute, über alle Projekte (nur Zahl) */
  upcoming: number;
}
