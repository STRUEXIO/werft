import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- ADR 0347: material and rental lists (resources tool) ---------- */

export const MATERIAL_ROWS_MAX = 500;
/** A line of the list: what, how many are planned, from whom (rental company, supplier) */
export const materialRowSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().max(200),
  group: z.string().trim().max(60).default(''),
  supplier: z.string().trim().max(120).default(''),
  qty: z.number().int().min(0).max(100_000).default(1),
  note: z.string().trim().max(500).default(''),
});
export type MaterialRow = z.infer<typeof materialRowSchema>;
/** Counted on the day – separate from the plan, so several people can count at once */
export interface MaterialCount {
  out: number;
  back: number;
  broken: number;
}
export const MATERIAL_COUNT_FIELDS = ['out', 'back', 'broken'] as const;
const rowsSchema = z
  .array(materialRowSchema)
  .max(MATERIAL_ROWS_MAX, `Höchstens ${MATERIAL_ROWS_MAX} Zeilen`)
  .refine((r) => new Set(r.map((x) => x.id)).size === r.length, 'Zeilen doppelt');

export const createMaterialListInput = z.object({
  opId: opIdSchema,
  id: uuidSchema.optional(),
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
  areaId: uuidSchema.nullable().optional(),
  outDay: daySchema.nullable().optional(),
  backDay: daySchema.nullable().optional(),
  /** ADR 0352: the event the list belongs to */
  eventId: uuidSchema.nullable().optional(),
  rows: rowsSchema.optional(),
});
export const updateMaterialListInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
    outDay: daySchema.nullable(),
    backDay: daySchema.nullable(),
    notes: z.string().trim().max(5000),
    rows: rowsSchema,
    eventId: uuidSchema.nullable(),
  }),
});
/** Count step: +/- on one field of one row, or set it to a value (counting in one go) */
export const materialCountInput = z
  .object({ opId: opIdSchema, rowId: z.string().min(1).max(40), field: z.enum(MATERIAL_COUNT_FIELDS), delta: z.number().int().min(-1000).max(1000).optional(), value: z.number().int().min(0).max(100_000).optional() })
  .refine((x) => (x.delta === undefined) !== (x.value === undefined), 'Entweder Schritt oder Wert');
export const removeMaterialListInput = z.object({ opId: opIdSchema });

export interface MaterialListDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  outDay: string | null;
  backDay: string | null;
  /** ADR 0352 */
  eventId: string | null;
  notes: string;
  rows: MaterialRow[];
  counts: Record<string, MaterialCount>;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export interface MaterialImportDto {
  list: MaterialListDto;
  imported: number;
  warnings: string[];
}
