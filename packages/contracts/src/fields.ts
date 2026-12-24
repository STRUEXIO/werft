import { z } from 'zod';
import { FIELD_KINDS, FIELD_OPTIONS_MAX, FIELD_PERSONS_MAX, FIELD_TEXT_MAX, PERSON_SOURCES, type ColorValue, type FieldKind, type PersonSource } from '@werft/domain';
import { colorValueSchema } from './projects.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Eigene Felder (P18): je Projekt, erscheinen erst, wenn es eins gibt. Werte stehen an der Aufgabe und werden als
 * Delta gesetzt (parallele Änderungen an verschiedenen Feldern überschreiben sich nicht).
 */
/** ADR 0239: Liste nur bei Personenfeldern mit Mehrfachauswahl */
export type FieldValue = string | number | boolean | string[];

export interface FieldOptionDto {
  id: string;
  name: string;
  color: ColorValue;
}

export interface CustomFieldDto {
  listIds?: string[] | null;
  id: string;
  name: string;
  kind: FieldKind;
  /** nur bei „Auswahl“ */
  options: FieldOptionDto[];
  /** ADR 0238: nur bei „Person“ – woher die Auswahl kommt (fehlt = Mitglieder) */
  source?: PersonSource;
  /** ADR 0239: nur bei „Person“ – mehrere Personen (Wert = Liste) */
  multiple?: boolean;
  /** ADR 0239: Wert auf Karten und Zeilen zeigen */
  showOnCard?: boolean;
  position: string;
  version: number;
}

const fieldName = z.string().trim().min(1, 'Bitte einen Namen eingeben').max(40);
export const fieldOptionSchema = z.object({ id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/), name: z.string().trim().min(1).max(40), color: colorValueSchema });
const optionsSchema = z
  .array(fieldOptionSchema)
  .max(FIELD_OPTIONS_MAX)
  .refine((o) => new Set(o.map((x) => x.id)).size === o.length, { message: 'Doppelte Auswahlwerte' });

export const createFieldInput = z.object({
  listIds: z.array(uuidSchema).min(1).max(100).nullable().optional(),
  opId: opIdSchema,
  /** vom Client vergeben (Ausgangskorb) */
  id: uuidSchema.optional(),
  name: fieldName,
  kind: z.enum(FIELD_KINDS),
  options: optionsSchema.default([]),
  source: z.enum(PERSON_SOURCES).optional(),
  multiple: z.boolean().optional(),
  showOnCard: z.boolean().optional(),
});
export type CreateFieldInput = z.infer<typeof createFieldInput>;

export const updateFieldInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  /** Art bleibt; entfernte Auswahlwerte verschwinden aus allen Aufgaben */
  patch: patchOf({ name: fieldName, options: optionsSchema, afterId: uuidSchema.nullable(), listIds: z.array(uuidSchema).min(1).max(100).nullable(), source: z.enum(PERSON_SOURCES), multiple: z.boolean(), showOnCard: z.boolean() }),
});
export type UpdateFieldInput = z.infer<typeof updateFieldInput>;

/** Werte setzen: Feld-ID → Wert, null = leeren. Geprüft wird je Art auf dem Server. */
export const setFieldValuesInput = z.object({
  opId: opIdSchema,
  set: z.record(uuidSchema, z.union([z.string().max(FIELD_TEXT_MAX), z.number().finite(), z.boolean(), z.array(z.string().min(1).max(80)).max(FIELD_PERSONS_MAX), z.null()])).refine((o) => Object.keys(o).length > 0 && Object.keys(o).length <= 30, {
    message: 'Keine Änderung übergeben',
  }),
});
export type SetFieldValuesInput = z.infer<typeof setFieldValuesInput>;

/** ADR 0238: Person (nur Name) aus einem Kontaktfeld heraus anlegen */
export const createNamedContactInput = z.object({ opId: opIdSchema, id: uuidSchema, name: z.string().trim().min(1, 'Bitte einen Namen eingeben').max(200), areaId: uuidSchema.nullable().default(null) });
export type CreateNamedContactInput = z.infer<typeof createNamedContactInput>;
/** ADR 0238: Namen der Kontakte für Kontaktfelder */
export interface ContactNameDto {
  id: string;
  name: string;
}
