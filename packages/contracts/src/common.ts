import { z } from 'zod';

/** Operation ID of the client: makes repetitions after network errors idempotent (guideline, page 6). */
export const opIdSchema = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);
export const uuidSchema = z.uuid();
export const nameSchema = z.string().trim().min(1).max(120);
export const emailSchema = z.email().trim().toLowerCase().max(254);

/**
 * PATCH schemes are always built over this, never with `.partial()` (taken from KaBa): zod 4 sets defaults
 * otherwise even in the case of missing fields and thus overwrites values that were not passed at all.
 */
export function patchOf<T extends z.ZodRawShape>(shape: T) {
  const optional = Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, (v as z.ZodType).optional()])) as unknown as {
    [K in keyof T]: z.ZodOptional<T[K]>;
  };
  return z
    .object(optional)
    .strict()
    .refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'Keine Änderung übergeben' });
}
