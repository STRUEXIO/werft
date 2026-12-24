import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Personen & Teilnahme (W6/G06+G14 Stufe 1, ADR 0080) ---------- */

/**
 * Kontakt ≠ Benutzerkonto ≠ Teilnahme: keines erzeugt das andere. Personendaten sehen nur die Projektleitung und
 * ausdrücklich freigeschaltete Mitglieder („gesondertes Recht“) – nie Gäste, nie über die allgemeine Mitgliederliste.
 */
export const REGISTRATION_STATES = ['requested', 'confirmed', 'waitlist', 'cancelled'] as const;
export type RegistrationState = (typeof REGISTRATION_STATES)[number];

const contactFields = {
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(200),
  email: z.string().trim().toLowerCase().email('Bitte eine gültige E-Mail-Adresse').max(254).nullable(),
  phone: z.string().trim().max(60).nullable(),
  organization: z.string().trim().max(200).nullable(),
  /** Fachfunktion (Referentin, Helfer …) – gibt keine Rechte */
  functionLabel: z.string().trim().max(80).nullable(),
  note: z.string().trim().max(2000).nullable(),
  /** ADR 0250: more ways to reach someone */
  mobile: z.string().trim().max(60).nullable(),
  website: z
    .string()
    .trim()
    .max(300)
    .regex(/^https?:\/\/\S+$/i, 'Bitte eine Adresse mit http:// oder https://')
    .nullable(),
  address: z.string().trim().max(300).nullable(),
  extraLabel: z.string().trim().max(40).nullable(),
  extraValue: z.string().trim().max(200).nullable(),
  /** ADR 0351: the contact is this provider of the workspace directory (null = not linked) */
  providerId: uuidSchema.nullable(),
  /** small profile picture (browser scales to 256 px) – personal data like the rest of the contact */
  photo: z
    .string()
    .max(90_000)
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
    .nullable(),
};
export const createContactInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  name: contactFields.name,
  email: contactFields.email.optional(),
  phone: contactFields.phone.optional(),
  organization: contactFields.organization.optional(),
  functionLabel: contactFields.functionLabel.optional(),
  note: contactFields.note.optional(),
  mobile: contactFields.mobile.optional(),
  website: contactFields.website.optional(),
  address: contactFields.address.optional(),
  extraLabel: contactFields.extraLabel.optional(),
  extraValue: contactFields.extraValue.optional(),
  photo: contactFields.photo.optional(),
  providerId: contactFields.providerId.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateContactInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(contactFields) });
export const peopleAccessInput = z.object({ opId: opIdSchema, userIds: z.array(z.string().min(1).max(100)).max(50), retentionDays: z.number().int().min(30).max(3650).nullable().optional() });

export const createRegistrationInput = z.object({ opId: opIdSchema, id: uuidSchema, contactId: uuidSchema, state: z.enum(['requested', 'confirmed']).default('requested') });
/** ADR 0343: guest list – a companion of a registered person (no contact of its own) */
export const companionSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().max(200).default(''),
  menu: z.string().trim().max(60).default(''),
  child: z.boolean().default(false),
  diet: z.string().trim().max(300).default(''),
  /** ADR 0349: own guest fields (field id → text or yes/no) */
  extra: z.record(z.string().min(1).max(40), z.union([z.string().trim().max(200), z.boolean()])).default({}),
});
export type Companion = z.infer<typeof companionSchema>;
/** ADR 0349: own guest fields of an event (e.g. „Strom am Platz“, „Dolmetschung“) */
export const guestFieldSchema = z.object({ id: z.string().min(1).max(40), name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(40), kind: z.enum(['check', 'text']) });
export type GuestField = z.infer<typeof guestFieldSchema>;
export const GUEST_FIELDS_MAX = 6;
const guestExtraSchema = z.record(z.string().min(1).max(40), z.union([z.string().trim().max(200), z.boolean()])).refine((x) => Object.keys(x).length <= GUEST_FIELDS_MAX, 'Zu viele Angaben');
export const COMPANIONS_MAX = 20;
export const updateRegistrationInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    state: z.enum(REGISTRATION_STATES),
    attended: z.boolean().nullable(),
    /** ADR 0343: guest list details */
    menu: z.string().trim().max(60),
    diet: z.string().trim().max(300),
    group: z.string().trim().max(60),
    extra: guestExtraSchema,
    companions: z
      .array(companionSchema)
      .max(COMPANIONS_MAX, `Höchstens ${COMPANIONS_MAX} Begleitpersonen`)
      .refine((x) => new Set(x.map((c) => c.id)).size === x.length, 'Begleitpersonen doppelt'),
  }),
});

/* ---------- ADR 0343: seating plan per event ---------- */
export const SEATING_TABLES_MAX = 150;
export const seatingTableSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().min(1, 'Bitte einen Tischnamen angeben').max(60),
  seats: z.number().int().min(1).max(100),
  shape: z.enum(['round', 'long']).default('round'),
  /** ADR 0349: note for the table (e.g. „Beamer, Strom“, „Presse“) */
  note: z.string().trim().max(200).default(''),
});
export type SeatingTable = z.infer<typeof seatingTableSchema>;
/** Person key: the registration id (main person) or `registrationId:companionId` */
export const seatKeySchema = z.string().regex(/^[0-9a-f-]{36}(:[A-Za-z0-9_-]{1,40})?$/, 'Ungültige Person');
export const updateSeatingInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    /** ADR 0349: name of the choice (Menü, Workshop, Sprache …) */
    choiceLabel: z.string().trim().min(1).max(40),
    fields: z.array(guestFieldSchema).max(GUEST_FIELDS_MAX, `Höchstens ${GUEST_FIELDS_MAX} Angaben`).refine((f) => new Set(f.map((x) => x.id)).size === f.length, 'Angaben doppelt'),
    menus: z.array(z.string().trim().min(1).max(60)).max(12, 'Höchstens 12 Menüs').refine((m) => new Set(m.map((x) => x.toLowerCase())).size === m.length, 'Menüs doppelt'),
    tables: z.array(seatingTableSchema).max(SEATING_TABLES_MAX, `Höchstens ${SEATING_TABLES_MAX} Tische`).refine((t) => new Set(t.map((x) => x.id)).size === t.length, 'Tische doppelt'),
    places: z.record(seatKeySchema, z.string().min(1).max(40)).refine((p) => Object.keys(p).length <= 3000, 'Zu viele Zuordnungen'),
  }),
});
export interface SeatingDto {
  eventId: string;
  /** ADR 0349: name of the choice and its options (`menus` for historical reasons) */
  choiceLabel: string;
  fields: GuestField[];
  menus: string[];
  tables: SeatingTable[];
  /** person key → table id (only confirmed persons; stale keys are dropped when read) */
  places: Record<string, string>;
  version: number;
}
export const promoteInput = z.object({ opId: opIdSchema });
/** Anmeldung aus dem Eingang übernehmen (ADR 0080): Kontakt aus Absender oder vorhandener Kontakt */
export const intakeRegistrationInput = z.object({ opId: opIdSchema, eventId: uuidSchema, contactId: uuidSchema.optional(), registrationId: uuidSchema });

export interface ContactDto {
  id: string;
  projectId: string;
  areaId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  organization: string | null;
  functionLabel: string | null;
  note: string | null;
  mobile: string | null;
  website: string | null;
  address: string | null;
  extraLabel: string | null;
  extraValue: string | null;
  /** ADR 0250: profile picture by URL (never inlined), null without picture */
  photoUrl: string | null;
  /** ADR 0351: linked provider of the workspace directory */
  provider: { id: string; name: string; trade: string } | null;
  sourceIntakeId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** Anzahl Anmeldungen (sichtbare Termine) */
  registrations: number;
}

export interface ContactCreatedDto {
  contact: ContactDto;
  /** gleiche E-Mail-Adresse bei anderen Kontakten – nur ein Prüfhinweis, nie zusammengeführt */
  similar: { id: string; name: string }[];
}

export interface RegistrationDto {
  id: string;
  eventId: string;
  contactId: string;
  contactName: string;
  contactEmail: string | null;
  state: RegistrationState;
  intakeItemId: string | null;
  /** Wartelisten-Reihenfolge (1 = rückt zuerst nach) */
  waitlistPosition: number | null;
  attended: boolean | null;
  attendedAt: string | null;
  /** ADR 0343: guest list */
  menu: string;
  diet: string;
  group: string;
  extra: Record<string, string | boolean>;
  companions: Companion[];
  createdAt: string;
  version: number;
}

export interface EventRegistrationsDto {
  items: RegistrationDto[];
  capacity: number | null;
  seats: SeatsDto;
}

/** Belegung – nur Zahlen, für alle sichtbar, die den Termin sehen */
export interface SeatsDto {
  confirmed: number;
  requested: number;
  waitlist: number;
}

export interface PeopleAccessDto {
  /** darf die aktuelle Person Personendaten sehen? */
  allowed: boolean;
  /** freigeschaltete Mitglieder (nur für die Leitung) */
  userIds: string[];
  /** ADR 0081: Aufbewahrungsfrist in Tagen nach dem letzten Termin (null = keine automatische Löschung) */
  retentionDays: number | null;
}

/**
 * ADR 0227: Beteiligte (Kontakte ohne Konto) an Aufgaben – für Zeilenhinweis, Filter und Verteilung. Nur mit
 * Personendaten-Recht; nur sichtbare Aufgaben und Kontakte. Je Aufgabe und Kontakt ein Eintrag mit allen Rollen.
 */
export interface TaskContactDto {
  taskId: string;
  contactId: string;
  name: string;
  roles: string[];
  /** Aufgabe erledigt (für die Verteilung offener Aufgaben) */
  done: boolean;
  /** Bereich der Aufgabe (für die Verteilung im gewählten Bereich) */
  areaId: string | null;
}

/** ADR 0351: where a contact appears by name in the project – run sheets ("Wer") and material lists (supplier) */
export interface ContactUsesDto {
  runSheets: { id: string; title: string; day: string; rows: number }[];
  materials: { id: string; title: string; rows: number }[];
}
