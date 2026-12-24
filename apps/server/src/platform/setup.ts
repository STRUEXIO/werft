import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { count } from 'drizzle-orm';
import { config } from '../app/config.js';
import { AppError } from '../app/errors.js';
import { db, schema, sql } from './db/index.js';

/**
 * Ersteinrichtung (aus KaBa übernommen): Das erste Konto lässt sich nur mit dem Einrichtungsschlüssel anlegen.
 * Der Schlüssel kommt aus WERFT_SETUP_KEY oder wird beim Start zufällig erzeugt und nur ins Log geschrieben.
 */
let mintedKey: string | null = null;

/**
 * Registrierung läuft nur über geprüfte Wege (für den Better-Auth-Hook):
 * setup = Einrichtungsschlüssel, invite = gültiger Einladungstoken (Postfach damit nachgewiesen).
 */
export const signupContext = new AsyncLocalStorage<{ kind: 'setup' | 'invite'; email: string }>();

export async function needsSetup(): Promise<boolean> {
  const [row] = await db.select({ n: count() }).from(schema.user);
  return (row?.n ?? 0) === 0;
}

export async function announceSetup(): Promise<void> {
  if (!(await needsSetup())) return;
  if (!config.setupKey) mintedKey = randomBytes(24).toString('base64url');
  const line = '═'.repeat(64);
  console.log(
    [
      '',
      line,
      '  Werft ist noch nicht eingerichtet.',
      `  Öffne ${config.publicUrl} und lege das erste Konto an.`,
      config.setupKey ? '  Einrichtungsschlüssel: Wert der Variable WERFT_SETUP_KEY' : `  Einrichtungsschlüssel: ${mintedKey}`,
      config.adminEmail ? `  Nur für die E-Mail-Adresse: ${config.adminEmail}` : '',
      line,
      '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Nur für Tests: festen Schlüssel setzen */
export function setSetupKeyForTests(key: string): void {
  mintedKey = key;
}

/**
 * Prüft Schlüssel und Adresse und führt `create` aus. Parallele Versuche laufen über eine Advisory-Sperre
 * nacheinander; nach dem ersten Konto ist der Weg zu.
 */
export async function runSetup<T>(key: string, email: string, create: () => Promise<T>): Promise<T> {
  const conn = await sql.reserve();
  try {
    await conn`select pg_advisory_lock(${7_310_002})`;
    try {
      if (!(await needsSetup())) throw new AppError(409, 'unprocessable', 'Werft ist bereits eingerichtet.');
      const expected = config.setupKey ?? mintedKey;
      if (!expected || !safeEqual(key.trim(), expected)) {
        throw new AppError(403, 'forbidden', 'Der Einrichtungsschlüssel stimmt nicht. Du findest ihn im Container-Log.');
      }
      if (config.adminEmail && email.trim().toLowerCase() !== config.adminEmail) {
        throw new AppError(403, 'forbidden', 'Das erste Konto ist für eine andere E-Mail-Adresse vorgesehen (WERFT_ADMIN_EMAIL).');
      }
      const result = await signupContext.run({ kind: 'setup', email: email.trim().toLowerCase() }, create);
      mintedKey = null;
      return result;
    } finally {
      await conn`select pg_advisory_unlock(${7_310_002})`;
    }
  } finally {
    conn.release();
  }
}
