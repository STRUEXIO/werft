import { customType, timestamp } from 'drizzle-orm/pg-core';

/** Zeitpunkte immer als UTC-Instant (timestamptz) */
export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Positionsschlüssel (Fractional Indexing) werden Byte für Byte sortiert. Die Collation steht fest an der
 * Spalte, unabhängig von der Datenbank-Locale (aus KaBa übernommen).
 */
export const positionText = customType<{ data: string; notNull: true }>({
  dataType: () => 'text COLLATE "C"',
});

/** Binärdaten (Yjs-Zustände der Dokumente, Paket P12) */
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (v) => Buffer.from(v),
  fromDriver: (v) => new Uint8Array(v),
});

/** Wie `positionText`, aber leer erlaubt (Boardposition: Unteraufgaben haben keine, ADR 0172) */
export const positionTextNull = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});
