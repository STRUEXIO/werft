import { customType, timestamp } from 'drizzle-orm/pg-core';

/** Time points always as UTC instant (timestamptz) */
export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Fractional indexing is sorted byte by byte, and the collation is fixed at the column, regardless of the
 * database location (accorded from KaBa).
 */
export const positionText = customType<{ data: string; notNull: true }>({
  dataType: () => 'text COLLATE "C"',
});

/** Binary data (Yjs states of documents, package P12) */
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (v) => Buffer.from(v),
  fromDriver: (v) => new Uint8Array(v),
});

/** As `positionText`, but allowed empty (board position: subtasks have none, ADR 0172) */
export const positionTextNull = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});
