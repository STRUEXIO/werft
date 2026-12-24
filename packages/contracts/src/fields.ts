import { z } from 'zod';
import { FIELD_KINDS, FIELD_OPTIONS_MAX, FIELD_PERSONS_MAX, FIELD_TEXT_MAX, PERSON_SOURCES, type ColorValue, type FieldKind, type PersonSource } from '@werft/domain';
import { colorValueSchema } from './projects.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Custom fields (P18): per project, appear only when there is one. Values are set at the task and are set as
 * delta (parallel changes to different fields do not overwrite).
 */
/** ADR 0239: List only for multiple-selected persons */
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
  /** Only for "selection" */
  options: FieldOptionDto[];
  /** ADR 0238: only for “person” – where the selection comes from (missing = members) */
  source?: PersonSource;
  /** ADR 0239: only for “person” – several people (value = list) */
  multiple?: boolean;
  /** ADR 0239: Show value on cards and lines */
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
  /** assigned by the client (outgoing basket) */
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
  /** Type remains; remote selection values disappear from all tasks */
  patch: patchOf({ name: fieldName, options: optionsSchema, afterId: uuidSchema.nullable(), listIds: z.array(uuidSchema).min(1).max(100).nullable(), source: z.enum(PERSON_SOURCES), multiple: z.boolean(), showOnCard: z.boolean() }),
});
export type UpdateFieldInput = z.infer<typeof updateFieldInput>;

/** Set values: Field ID → Value, zero = empty. The check is performed on the server, per type. */
export const setFieldValuesInput = z.object({
  opId: opIdSchema,
  set: z.record(uuidSchema, z.union([z.string().max(FIELD_TEXT_MAX), z.number().finite(), z.boolean(), z.array(z.string().min(1).max(80)).max(FIELD_PERSONS_MAX), z.null()])).refine((o) => Object.keys(o).length > 0 && Object.keys(o).length <= 30, {
    message: 'Keine Änderung übergeben',
  }),
});
export type SetFieldValuesInput = z.infer<typeof setFieldValuesInput>;

/** ADR 0238: Create person (name only) from a contact field */
export const createNamedContactInput = z.object({ opId: opIdSchema, id: uuidSchema, name: z.string().trim().min(1, 'Bitte einen Namen eingeben').max(200), areaId: uuidSchema.nullable().default(null) });
export type CreateNamedContactInput = z.infer<typeof createNamedContactInput>;
/** ADR 0238: Contact Names for Contact Fields */
export interface ContactNameDto {
  id: string;
  name: string;
}
