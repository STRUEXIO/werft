import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { count } from 'drizzle-orm';
import { config } from '../app/config.js';
import { AppError } from '../app/errors.js';
import { db, schema, sql } from './db/index.js';

/**
 * Initial setup (taken from KaBa): The first account can only be created with the setup key, which comes from
 * WERFT_SETUP_KEY or is generated randomly at start and written only to the log.
 */
let mintedKey: string | null = null;

/**
 * Registration only runs through verified paths (for the Better-Auth-Hook): setup = setup key, invite = valid
 * invitation token (postbox thus proven).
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
      '  Werft has not been set up yet.',
      `  Open ${config.publicUrl} to create the first account.`,
      config.setupKey ? '  Setup key: use the value of WERFT_SETUP_KEY' : `  Setup key: ${mintedKey}`,
      config.adminEmail ? `  Allowed email address: ${config.adminEmail}` : '',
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

/** For tests only: Set a fixed key */
export function setSetupKeyForTests(key: string): void {
  mintedKey = key;
}

/**
 * Checks key and address and leads `create` Parallel attempts run through an advisory lock one after the other;
 * after the first account, the path is closed.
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
