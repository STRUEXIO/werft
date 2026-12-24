import { randomUUID } from 'node:crypto';
import { and, eq, lt, lte, or, isNull, sql } from 'drizzle-orm';
import { planAddDays, planLocal } from '@werft/domain';
import { db, plannerNotify } from './bridge.js';
import { planConnection, planSource, planOAuth, planMutation } from './schema.js';
import { bumpPlan, lockPlan } from './repository.js';
import { calendarKey, calendarRuntime, masked } from './service.js';
import { openPlan, sealPlan, PlanningError } from './security.js';
import { exchangeCalendar, fetchCalendar, type CalendarSecret } from './adapters.js';

/** Claim + Generation: verspätete Antworten dürfen Einstellungen/Trennen nicht rückgängig machen. */
export async function syncNextCalendar(): Promise<boolean> {
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ source: planSource, connection: planConnection })
      .from(planSource)
      .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
      .where(
        and(
          eq(planSource.enabled, true),
          eq(planConnection.paused, false),
          lte(planSource.nextSyncAt, new Date()),
          or(isNull(planSource.leaseUntil), lt(planSource.leaseUntil, new Date())),
        ),
      )
      .orderBy(planSource.nextSyncAt)
      .limit(1)
      .for('update', { of: planSource, skipLocked: true });
    const r = rows[0];
    if (!r) return null;
    const lease = randomUUID();
    await tx
      .update(planSource)
      .set({ leaseId: lease, leaseUntil: new Date(Date.now() + 10 * 60000) })
      .where(eq(planSource.id, r.source.id));
    return { ...r, lease };
  });
  if (!claimed) return false;
  const { source: s, connection: c, lease } = claimed;
  try {
    let secret = openPlan<CalendarSecret>(c.secret, calendarKey(), c.userId);
    const runtime = calendarRuntime(secret.oauth);
    if (
      (c.provider === 'google' || c.provider === 'microsoft') &&
      (!secret.expiresAt || secret.expiresAt < Date.now() + 60000)
    ) {
      // Verbindungen desselben Kontos dürfen denselben Refresh-Token nie gleichzeitig verwenden.
      secret = await db.transaction(async (tx) => {
        await lockPlan(tx, c.userId);
        const [current] = await tx.select().from(planConnection).where(eq(planConnection.id, c.id));
        if (!current || current.generation !== c.generation)
          throw new PlanningError(409, 'obsolete', 'Verbindung wurde geändert.');
        const old = openPlan<CalendarSecret>(current.secret, calendarKey(), c.userId);
        if ((old.expiresAt ?? 0) > Date.now() + 60000) return old;
        if (!old.refreshToken) throw new PlanningError(401, 'reauth', 'Kalenderzugang bitte erneuern.');
        const token = await exchangeCalendar(c.provider as 'google' | 'microsoft', calendarRuntime(old.oauth), {
          grant_type: 'refresh_token',
          refresh_token: old.refreshToken,
        });
        const updated = {
          ...old,
          accessToken: token.access_token,
          refreshToken: token.refresh_token ?? old.refreshToken,
          expiresAt: Date.now() + token.expires_in * 1000,
        };
        await tx
          .update(planConnection)
          .set({ secret: sealPlan(updated, calendarKey(), c.userId) })
          .where(eq(planConnection.id, c.id));
        return updated;
      });
    }
    const today = planLocal(Date.now(), s.zone).day;
    const from = [planAddDays(today, -365), [planAddDays(today, -30), s.requestedFrom ?? '9999'].sort()[0]!]
      .sort()
      .at(-1)!;
    const to = [planAddDays(today, 366), [planAddDays(today, 181), s.requestedTo ?? '0000'].sort().at(-1)!].sort()[0]!;
    const sameWindow = s.fromDay === from && s.toDay === to;
    const result = await fetchCalendar(
      c.provider,
      secret,
      runtime,
      s,
      from,
      to,
      sameWindow ? s.syncState : {},
      sameWindow ? s.occurrences : [],
      c.account,
    );
    await db.transaction(async (tx) => {
      await lockPlan(tx, c.userId);
      const [current] = await tx
        .select({ s: planSource, c: planConnection })
        .from(planSource)
        .innerJoin(planConnection, eq(planSource.connectionId, planConnection.id))
        .where(eq(planSource.id, s.id));
      if (
        !current ||
        current.s.generation !== s.generation ||
        current.c.generation !== c.generation ||
        current.s.leaseId !== lease ||
        current.c.paused ||
        !current.s.enabled
      )
        return;
      await tx
        .update(planSource)
        .set({
          occurrences: masked(result.items, s.display === 'details'),
          syncState: result.sync,
          fromDay: from,
          toDay: to,
          health: result.items.some((i) => i.incomplete) ? 'error' : 'ready',
          error: result.items.some((i) => i.incomplete) ? 'Ein Termin hat keine verlässliche Dauer.' : null,
          checkedAt: new Date(),
          attempts: 0,
          leaseId: null,
          leaseUntil: null,
          nextSyncAt: new Date(Date.now() + 5 * 60000),
        })
        .where(eq(planSource.id, s.id));
      await bumpPlan(tx, c.userId);
      await plannerNotify(tx, c.userId);
    });
  } catch (err) {
    const known = err instanceof PlanningError ? err : null;
    const revoked = known?.code === 'access_revoked';
    const reauth = known?.code === 'reauth';
    const retryAfter = Number((known?.current as { retryAfter?: number } | undefined)?.retryAfter ?? 0);
    const delay = Math.max(retryAfter, Math.min(3600, 30 * 2 ** Math.min(s.attempts, 7)));
    await db.transaction(async (tx) => {
      await lockPlan(tx, c.userId);
      const result = await tx
        .update(planSource)
        .set({
          health: reauth ? 'reauth' : 'error',
          error: known?.message ?? 'Kalenderabruf fehlgeschlagen. Bitte später erneut versuchen.',
          ...(revoked ? { occurrences: [], syncState: {} } : {}),
          attempts: s.attempts + 1,
          leaseId: null,
          leaseUntil: null,
          nextSyncAt: new Date(Date.now() + (delay + Math.random() * 15) * 1000),
        })
        .where(and(eq(planSource.id, s.id), eq(planSource.generation, s.generation), eq(planSource.leaseId, lease)))
        .returning({ id: planSource.id });
      if (result.length) {
        await bumpPlan(tx, c.userId);
        await plannerNotify(tx, c.userId);
      }
    });
  }
  return true;
}
let running = false;
export function startPlanningWorker() {
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (let n = 0; n < 20 && (await syncNextCalendar()); n++);
      await db.delete(planOAuth).where(lt(planOAuth.expiresAt, new Date()));
      await db.delete(planMutation).where(lt(planMutation.createdAt, new Date(Date.now() - 7 * 86400000)));
    } catch {
      console.warn('Persönliche Kalender: Abruf wird später wiederholt.');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 30000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
