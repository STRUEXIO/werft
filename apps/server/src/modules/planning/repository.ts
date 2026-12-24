import { and, eq, sql } from 'drizzle-orm';
import { defaultPlanPrefs } from '@werft/domain';
import { db, type Tx } from './bridge.js';
import { planAccount, planConnection, planSource } from './schema.js';
import { planningFail } from './security.js';

/** Eine Sperre je Person serialisiert Vorschau/Änderung und verhindert verlorene Revisionen. */
export async function lockPlan(tx: Tx, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'planning:' + userId},0))`);
}
export async function accountOf(q: Tx | typeof db, userId: string, zone: string) {
  const [a] = await q.select().from(planAccount).where(eq(planAccount.userId, userId));
  return a ?? { userId, prefs: defaultPlanPrefs(zone), revision: 0 };
}
export async function bumpPlan(tx: Tx, userId: string, zone = 'Europe/Berlin') {
  await tx
    .insert(planAccount)
    .values({ userId, prefs: defaultPlanPrefs(zone), revision: 1 })
    .onConflictDoUpdate({ target: planAccount.userId, set: { revision: sql`${planAccount.revision}+1` } });
}
export async function connectionOf(q: Tx | typeof db, userId: string, id: string) {
  const [c] = await q
    .select()
    .from(planConnection)
    .where(and(eq(planConnection.userId, userId), eq(planConnection.id, id)));
  return c ?? planningFail('not_found', 'Kalenderverbindung nicht gefunden.', 404);
}
export async function sourceOf(q: Tx | typeof db, userId: string, id: string) {
  const [r] = await q
    .select({ source: planSource, connection: planConnection })
    .from(planSource)
    .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
    .where(and(eq(planSource.id, id), eq(planConnection.userId, userId)));
  return r ?? planningFail('not_found', 'Kalender nicht gefunden.', 404);
}
export function expectVersion(actual: number, expected: number) {
  if (actual !== expected)
    planningFail('version_conflict', 'Dieser Eintrag wurde inzwischen geändert. Bitte neu laden.', 409, {
      version: actual,
    });
}
