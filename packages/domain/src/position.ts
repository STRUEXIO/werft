import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * Fractional indexing, taken from KaBa. Each sortable element carries a string that is sorted byte by byte
 * column in PostgreSQL with `COLLATE "C"`In the normal case, a displacement only changes the key of the moving
 * element.
 */
export function keyBetween(before: string | null | undefined, after: string | null | undefined): string {
  const a = before ?? null;
  const b = after ?? null;
  if (a !== null && b !== null && a >= b) throw new PositionCollisionError(a, b);
  return generateKeyBetween(a, b);
}

export function keysBetween(before: string | null, after: string | null, n: number): string[] {
  return generateNKeysBetween(before, after, n);
}

/** Simultaneous inserts in the same place: Caller must reread or redistribute the neighbors. */
export class PositionCollisionError extends Error {
  constructor(
    public readonly before: string,
    public readonly after: string,
  ) {
    super(`Positionskollision: ${before} >= ${after}`);
  }
}

/** Sorted by position, stable by ID when tied (byte comparison such as `COLLATE "C"`). */
export function byPosition<T extends { position: string; id: string }>(a: T, b: T): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
