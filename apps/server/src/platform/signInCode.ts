import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import { db, schema } from './db/index.js';

/**
 * ADR 0279: one-time sign-in codes. A sign-in way outside Better Auth (SAML) has proven the person and issues a code;
 * the browser exchanges it at `/api/auth/sign-in-code` for a normal Better Auth session (same cookie, same hooks).
 * Valid 2 minutes, once; only the checksum is stored.
 */
const hash = (code: string) => createHash('sha256').update(code).digest('hex');
const safeRedirect = (r: string) => (r.startsWith('/') && !r.startsWith('//') && !r.startsWith('/\\') ? r : '/');

export async function issueSignInCode(userId: string, redirect: string): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  await db.delete(schema.signInCode).where(lt(schema.signInCode.expiresAt, new Date()));
  await db.insert(schema.signInCode).values({ hash: hash(code), userId, redirect: safeRedirect(redirect), expiresAt: new Date(Date.now() + 120_000) });
  return code;
}

export async function consumeSignInCode(code: string): Promise<{ userId: string; redirect: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(code)) return null;
  const [row] = await db
    .delete(schema.signInCode)
    .where(and(eq(schema.signInCode.hash, hash(code)), gt(schema.signInCode.expiresAt, new Date())))
    .returning();
  return row ? { userId: row.userId, redirect: safeRedirect(row.redirect) } : null;
}
