import { z } from 'zod';
import { TIME_PATTERN } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Resources & Assignments (W6/G09 Level 1) ADR 0083 ---------- */

/**
 * Resource (room, material, vehicle...) with units: 1 = exclusive, more = quantity resource. Bookings are
 * semi-open time intervals [Start, End] – until 12 noon does not collide with 12 noon; buffer of the resource
 * applies on both sides. Confirmed bookings are checked by the server serialized; tasks do not reserve
 * anything.
 */
export const RESOURCE_KINDS = ['room', 'material', 'vehicle', 'other'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const BOOKING_STATES = ['requested', 'confirmed', 'cancelled'] as const;
export type BookingState = (typeof BOOKING_STATES)[number];
/** Deployment: open (unoccupied) · assigned (waiting for commitment) · promised · cancelled */
export type ShiftState = 'open' | 'assigned' | 'confirmed' | 'declined';

const timeSchema = z.string().regex(TIME_PATTERN, 'Uhrzeit als HH:MM');
/** Time window in the zone of installation; end empty = same day */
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
  /** common instruction (meeting point, sequence) – see all divided */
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
  /** Local time in `timeZone` */
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  timeZone: string;
}

export interface ResourceDto {
  id: string;
  /** ADR 0096: zero = resource of the workspace (bookable from all projects managed by the administration) */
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
  /** plans: management / members with "edit" - otherwise only own assignments */
  planner: boolean;
  resources: ResourceDto[];
  bookings: BookingDto[];
  shifts: ShiftDto[];
  /** ADR 0096: Assignment of common resources by other projects – only time and amount, never project or occasion */
  busy: BusyDto[];
}

export interface BusyDto extends SlotDto {
  resourceId: string;
  quantity: number;
}

/** ADR 0096: Resources of the Workspace (Administration) */
export const createSharedResourceInput = createResourceInput.omit({ areaId: true });
export interface SharedResourceDto extends ResourceDto {
  /** confirmed bookings from today, across all projects (number only) */
  upcoming: number;
}
