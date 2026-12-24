import { asc, eq } from 'drizzle-orm';
import { db, type Tx } from '../../platform/db/index.js';
import { identityProvider } from './schema.js';

// Instance-wide technical configuration; only the instance administration writes.
export const providers = (q: Tx | typeof db = db) => q.select().from(identityProvider).orderBy(asc(identityProvider.label), asc(identityProvider.id));
export async function provider(id: string, q: Tx | typeof db = db) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return (await q.select().from(identityProvider).where(eq(identityProvider.id, id)))[0] ?? null;
}
