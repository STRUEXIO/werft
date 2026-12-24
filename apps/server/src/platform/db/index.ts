import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { config } from '../../app/config.js';
import * as schema from './schema.js';

// ADR 0285: connections per process (processes × pool must stay below max_connections of PostgreSQL)
const poolMax = Math.min(100, Math.max(2, Number(process.env.WERFT_DB_POOL) || 10));
// ADR 0285: own CA of a managed database (e.g. the provider's certificate bundle) – certificate and name are checked
const caFile = process.env.DB_SSL_CA?.trim();
const tls = caFile ? { ssl: { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } } : {};
export const sql = postgres(config.databaseUrl, { max: poolMax, onnotice: () => {}, ...tls });
export const db = drizzle(sql, { schema });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
export { schema };

function migrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/index.js → ../drizzle ; src/platform/db/index.ts → ../../../drizzle
  for (const candidate of [path.resolve(here, '../drizzle'), path.resolve(here, '../../../drizzle')]) {
    if (existsSync(path.join(candidate, 'meta/_journal.json'))) return candidate;
  }
  throw new Error('Migrationsordner nicht gefunden');
}

/** Migrations run at start; the advisory lock ensures that several instances only execute them once. */
export async function runMigrations(): Promise<void> {
  const migrator = postgres(config.databaseUrl, { max: 1, onnotice: () => {}, ...tls });
  try {
    await migrator`select pg_advisory_lock(${7_310_001})`;
    await migrate(drizzle(migrator), { migrationsFolder: migrationsFolder() });
    await migrator`select pg_advisory_unlock(${7_310_001})`;
  } finally {
    await migrator.end();
  }
}

/** Wait at the container launch until PostgreSQL is reachable */
export async function waitForDatabase(maxSeconds = 60): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await sql`select 1`;
      return;
    } catch (err) {
      if (Date.now() - started > maxSeconds * 1000) throw err;
      console.log('Warte auf Datenbank …');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Database error code (postgres.js sets `code`, drizzle packs it in `cause`) */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code ?? e?.cause?.code;
}

const TRANSIENT = new Set(['40P01', '40001']);

/**
 * Repeat transaction in temporary conflicts (deadlock, serialization) limited (from KaBa).The function must
 * read everything within the transaction; side effects only about events and orders in the same transaction.
 */
export async function txRetry<T>(label: string, fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await db.transaction(fn);
    } catch (err) {
      const code = pgCode(err);
      if (!code || !TRANSIENT.has(code) || i >= attempts) throw err;
      console.warn(`Transaktion ${label}: ${code}, neuer Versuch ${i + 1}/${attempts}`);
      await new Promise((r) => setTimeout(r, 15 * i + Math.random() * 25));
    }
  }
}
