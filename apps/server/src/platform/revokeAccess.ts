import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from './db/index.js';
import { schema } from './db/index.js';

/**
 * ADR 0374: when the sessions of a person end (password reset, „Sitzungen beenden“ by the administration),
 * their API accesses and CalDAV passwords end too – otherwise whoever held the account briefly keeps a way in.
 * Returns how many accesses were revoked.
 */
export async function revokePersonalAccess(tx: Tx, userId: string): Promise<number> {
  const now = new Date();
  const api = await tx.update(schema.apiToken).set({ revokedAt: now }).where(and(eq(schema.apiToken.userId, userId), isNull(schema.apiToken.revokedAt))).returning({ id: schema.apiToken.id });
  const dav = await tx.update(schema.caldavAccess).set({ revokedAt: now }).where(and(eq(schema.caldavAccess.userId, userId), isNull(schema.caldavAccess.revokedAt))).returning({ id: schema.caldavAccess.id });
  return api.length + dav.length;
}
