import { addDays } from '@werft/domain';
import type { CapacityForecastDto, capacityForecastInput } from '@werft/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { TimeCostOpenDto, TimeCostPlanDto, TimeRateDto } from '@werft/contracts';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { addTimeCostExpense, type BudgetCtx } from '../budget/service.js';
import { emitTime, type TimeCtx } from './service.js';

/**
 * ADR 0140 (briefing package F): hourly rates with validity and controlled assumption of released working time
 * as costs. only the line; only from released proofs; each booking at most once (`time_cost`), later
 * corrections as difference; preview with plan key, repetition about the operation.
 */
type Q = Tx | typeof db;
const { timeRate, timeCost, timeCostLine, timeReport, timeEntry, user } = schema;

function requireLead(ctx: TimeCtx) {
  if (ctx.role !== 'lead') throw forbidden('Stundensätze und Kostenübernahme verwaltet die Projektleitung.');
}

async function names(q: Q, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  return new Map(want.length ? (await q.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, want))).map((u) => [u.id, u.name]) : []);
}

const overlaps = (a: { userId: string | null; validFrom: string; validTo: string | null }, b: { userId: string | null; validFrom: string; validTo: string | null }) =>
  (a.userId ?? null) === (b.userId ?? null) && a.validFrom <= (b.validTo ?? '9999-12-31') && (a.validTo ?? '9999-12-31') >= b.validFrom;
const toDto = (r: typeof timeRate.$inferSelect, n: Map<string, string>, all: (typeof timeRate.$inferSelect)[] = []): TimeRateDto => ({
  id: r.id,
  userId: r.userId,
  userName: r.userId ? (n.get(r.userId) ?? null) : null,
  cents: r.cents,
  validFrom: r.validFrom,
  validTo: r.validTo,
  version: r.version,
  conflict: all.some((x) => x.id !== r.id && overlaps(x, r)),
});

export async function listRates(ctx: TimeCtx): Promise<TimeRateDto[]> {
  requireLead(ctx);
  const rows = await db.select().from(timeRate).where(eq(timeRate.projectId, ctx.projectId)).orderBy(asc(timeRate.validFrom));
  const n = await names(db, rows.map((r) => r.userId));
  return rows.map((r) => toDto(r, n, rows));
}

/** Lock for sentences per project (project line) – Lock order Project → sentences */
async function lockRates(tx: Tx, ctx: TimeCtx) {
  await tx.select({ id: schema.project.id }).from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
}

/** Periods of the same person (or the standard) must not overlap – otherwise the sentence would not be clear */
async function checkOverlap(tx: Tx, ctx: TimeCtx, userId: string | null, from: string, to: string | null, except?: string) {
  if (to && to < from) throw unprocessable('Das Ende liegt vor dem Beginn.', { validTo: ['vor Beginn'] });
  const rows = await tx.select().from(timeRate).where(eq(timeRate.projectId, ctx.projectId));
  const clash = rows.find((r) => r.id !== except && (r.userId ?? null) === userId && r.validFrom <= (to ?? '9999-12-31') && (r.validTo ?? '9999-12-31') >= from);
  if (clash) throw unprocessable('Für diesen Zeitraum gibt es schon einen Satz – bitte den vorhandenen beenden.', { validFrom: ['überschneidet'] });
}

export async function createRate(ctx: TimeCtx, input: { opId: string; id: string; userId: string | null; cents: number; validFrom: string; validTo: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TimeRateDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.rate.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireLead(ctx);
    // N07: Create/change sentences of a project one after the other – otherwise there will be overlaps in simultaneous requests
    await lockRates(tx, ctx);
    if (input.userId) {
      const [m] = await tx.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, input.userId)));
      if (!m || m.role === 'guest') throw unprocessable('Sätze gibt es nur für Mitglieder des Projekts.', { userId: ['kein Mitglied'] });
    }
    await checkOverlap(tx, ctx, input.userId, input.validFrom, input.validTo);
    const [r] = await tx.insert(timeRate).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, userId: input.userId, cents: input.cents, validFrom: input.validFrom, validTo: input.validTo, createdBy: ctx.actor.id }).returning();
    await emitTime(tx, ctx, opId, ctx.projectId);
    return toDto(r!, await names(tx, [r!.userId]));
  });
}

export async function updateRate(ctx: TimeCtx, id: string, input: { opId: string; expectedVersion: number; patch: { cents?: number; validFrom?: string; validTo?: string | null } }) {
  const { opId, ...request } = input;
  return runOperation<TimeRateDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.rate.update', request: { projectId: ctx.projectId, id, ...request } }, 200, async (tx) => {
    requireLead(ctx);
    await lockRates(tx, ctx);
    const [r] = await tx.select().from(timeRate).where(and(eq(timeRate.id, id), eq(timeRate.projectId, ctx.projectId))).for('update');
    if (!r) throw notFound();
    if (r.version !== input.expectedVersion) throw versionConflict(toDto(r, await names(tx, [r.userId])));
    const next = { cents: input.patch.cents ?? r.cents, validFrom: input.patch.validFrom ?? r.validFrom, validTo: input.patch.validTo === undefined ? r.validTo : input.patch.validTo };
    await checkOverlap(tx, ctx, r.userId, next.validFrom, next.validTo, r.id);
    const [u] = await tx.update(timeRate).set({ ...next, version: r.version + 1 }).where(eq(timeRate.id, r.id)).returning();
    await emitTime(tx, ctx, opId, ctx.projectId);
    return toDto(u!, await names(tx, [u!.userId]));
  });
}

export async function removeRate(ctx: TimeCtx, id: string, opId: string) {
  return runOperation<{ deleted: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.rate.delete', request: { projectId: ctx.projectId, id } }, 200, async (tx) => {
    requireLead(ctx);
    const del = await tx.delete(timeRate).where(and(eq(timeRate.id, id), eq(timeRate.projectId, ctx.projectId))).returning({ id: timeRate.id });
    if (!del.length) throw notFound();
    await emitTime(tx, ctx, opId, ctx.projectId);
    return { deleted: true as const };
  });
}

type Snap = { entries: { id: string; userId?: string; userName: string | null; day: string; minutes: number; taskId?: string | null; taskTitle?: string | null }[] };
/** `fromTaskId`/`oldCents` (R146-02): previous allocation and previous amount – change of task A → B */
function rateLookup(rates: (typeof timeRate.$inferSelect)[]) {
  const valid = (x: typeof timeRate.$inferSelect, day: string) => x.validFrom <= day && (x.validTo ?? '9999-12-31') >= day;
  // N07: several valid sentences on the same day are ambiguous – how to treat a missing sentence, never choose randomly
  return (userId: string | null, day: string): typeof timeRate.$inferSelect | 'ambiguous' | null => {
    const own = rates.filter((x) => x.userId === userId && valid(x, day));
    if (own.length > 1) return 'ambiguous';
    if (own.length === 1) return own[0]!;
    const std = rates.filter((x) => x.userId === null && valid(x, day));
    return std.length > 1 ? 'ambiguous' : (std[0] ?? null);
  };
}

// The caller checks both planning access and project leadership. Never return rate records.
export async function estimateDemand(input: typeof capacityForecastInput._output): Promise<CapacityForecastDto> {
  const rates = await db.select().from(timeRate).where(eq(timeRate.projectId, input.projectId));
  const lookup = rateLookup(rates);
  return { alternatives: Array.from({ length: input.weeks }, (_, i) => {
    const week = addDays(input.week, i * 7);
    const amounts: number[] = [];
    let personal = 0;
    for (let day = 0; day < 7; day++) {
      const rate = lookup(input.personId, addDays(week, day));
      if (!rate || rate === 'ambiguous') return { week, estimate: null };
      if (rate.userId !== null) personal++;
      amounts.push(Math.round(input.minutes * rate.cents / 60));
    }
    return { week, estimate: { low: Math.min(...amounts), high: Math.max(...amounts),
      basis: personal === 0 ? 'standard' : personal === 7 ? 'personal' : 'mixed' } };
  }) };
}

/** Project-wide net change against booked entries. Never expose individual rates or names. */
export async function pendingTime(q: Q, projectId: string) {
  // Exclude older versions of the same coverage before loading snapshot JSON.
  const scope = [timeReport.from, timeReport.to, timeReport.userId];
  const reports = await q.selectDistinctOn(scope, { from: timeReport.from, to: timeReport.to, userId: timeReport.userId,
    number: timeReport.number, snapshot: timeReport.snapshot }).from(timeReport)
    .where(eq(timeReport.projectId, projectId)).orderBy(...scope, desc(timeReport.number));
  reports.sort((a, b) => b.number - a.number);
  if (!reports.length) return;
  const rateFor = rateLookup(await q.select().from(timeRate).where(eq(timeRate.projectId, projectId)));
  const booked = await q.select().from(timeCost).where(eq(timeCost.projectId, projectId));
  const previous = new Map(booked.map(b => [b.entryId, b]));
  const entries = new Map<string, { entry: Snap['entries'][number]; number: number }>();
  for (const r of reports) {
    for (const entry of (r.snapshot as Snap).entries) {
      if (!entries.has(entry.id)) entries.set(entry.id, { entry, number: r.number });
    }
  }
  const legacy = [...entries.values()].filter(x => !x.entry.userId).map(x => x.entry.id);
  const owners = new Map(legacy.length ? (await q.select({ id: timeEntry.id, userId: timeEntry.userId }).from(timeEntry)
    .where(and(eq(timeEntry.projectId, projectId), inArray(timeEntry.id, legacy)))).map(e => [e.id, e.userId]) : []);
  const covering = (day: string, userId: string | null) =>
    reports.find(r => r.from <= day && day <= r.to && (!r.userId || r.userId === userId))?.number ?? 0;
  let deltaCents = 0, unratedMinutes = 0;
  for (const id of new Set([...entries.keys(), ...previous.keys()])) {
    const latest = entries.get(id);
    const prev = previous.get(id);
    const e = latest?.entry;
    const owner = e?.userId ?? owners.get(id) ?? null;
    const removal = prev?.day ? covering(prev.day, prev.userId) : 0;
    if (!latest || !e || latest.number < covering(e.day, owner) || latest.number < removal) {
      if (prev && removal > (prev.reportNumber ?? 0)) deltaCents -= prev.cents;
      continue;
    }
    if (prev && ((prev.reportNumber ?? 0) > latest.number ||
      (prev.minutes === e.minutes && (prev.day === null || prev.day === e.day)))) continue;
    const rate = rateFor(owner, e.day);
    if (!rate || rate === 'ambiguous') unratedMinutes += e.minutes;
    else deltaCents += Math.round(e.minutes * rate.cents / 60) - (prev?.cents ?? 0);
  }
  return deltaCents || unratedMinutes ? { deltaCents, unratedMinutes } : undefined;
}

type Change = { entryId: string; userId: string | null; taskId: string | null; taskTitle: string | null; day: string; minutes: number; rateCents: number | null; cents: number; delta: number; reason: 'new' | 'minutes' | 'day' | 'removed' | 'task'; fromTaskId?: string | null; oldCents?: number };

/**
 * 0.141 (check 0.139.1 N03–N06): Admissibility per booking form, which is relevant for one day (and one person)
 * latest Proof that covers it – older evidence does not turn back anything ()`stale`It shall be reconciled
 * against the most recent version ()`time_cost`: Minutes, day, sentence: changed minutes or another day result
 * in a difference, omitted bookings in the period a counter-booking.
 */
async function plan(q: Q, ctx: TimeCtx, reportId: string): Promise<TimeCostPlanDto & { changes: Change[]; report: typeof timeReport.$inferSelect }> {
  requireLead(ctx);
  const [r] = await q.select().from(timeReport).where(and(eq(timeReport.id, reportId), eq(timeReport.projectId, ctx.projectId)));
  if (!r) throw notFound('Diesen Nachweis gibt es nicht.');
  const all = await q.select({ id: timeReport.id, number: timeReport.number, from: timeReport.from, to: timeReport.to, userId: timeReport.userId }).from(timeReport).where(eq(timeReport.projectId, ctx.projectId));
  const newer = all.filter((x) => x.number > r.number);
  const covers = (x: { from: string; to: string; userId: string | null }, day: string, userId: string | null) => x.from <= day && day <= x.to && (!x.userId || x.userId === userId);
  // entirely covered by a recent proof (e.g. direct recast): clearly state which one applies
  const whole = newer.filter((x) => x.from <= r.from && x.to >= r.to && (!x.userId || x.userId === r.userId)).sort((a, b) => b.number - a.number)[0];
  if (whole) throw unprocessable(`Dieser Nachweis ist durch Nr. ${whole.number} ersetzt – bitte die neueste Fassung übernehmen.`);
  const snap = r.snapshot as Snap;
  // older proof without person/task per booking: add from the booking (if it still exists)
  const missing = snap.entries.filter((e) => !e.userId || e.taskId === undefined).map((e) => e.id);
  const fromEntry = new Map<string, { userId: string; taskId: string | null }>();
  if (missing.length) for (const e of await q.select({ id: timeEntry.id, userId: timeEntry.userId, taskId: timeEntry.taskId }).from(timeEntry).where(inArray(timeEntry.id, missing))) fromEntry.set(e.id, e);
  const rates = await q.select().from(timeRate).where(eq(timeRate.projectId, ctx.projectId));
  const rateFor = rateLookup(rates);
  // adopted versions: bookings of this proof + everything booked in the period (and for the person)
  const ids = snap.entries.map((e) => e.id);
  const booked = await q
    .select()
    .from(timeCost)
    .where(and(eq(timeCost.projectId, ctx.projectId), or(ids.length ? inArray(timeCost.entryId, ids) : undefined, and(gte(timeCost.day, r.from), lte(timeCost.day, r.to), r.userId ? eq(timeCost.userId, r.userId) : undefined))));
  const done = new Map(booked.map((c) => [c.entryId, c]));
  const missingNames = new Set<string>();
  const changes: Change[] = [];
  let skipped = 0;
  let stale = 0;
  for (const e of snap.entries) {
    const userId = e.userId ?? fromEntry.get(e.id)?.userId ?? null;
    const taskId = e.taskId !== undefined ? (e.taskId ?? null) : (fromEntry.get(e.id)?.taskId ?? null);
    const prev = done.get(e.id);
    // N06: a newer proof is relevant for this day or has already taken over this booking in a newer version
    if (newer.some((x) => covers(x, e.day, userId)) || (prev?.reportNumber != null && prev.reportNumber > r.number)) {
      stale++;
      continue;
    }
    // N04: unchanged = same minutes AND same day; a later set change alone does not re-evaluate anything
    const sameAmount = !!prev && prev.minutes === e.minutes && (prev.day === null || prev.day === e.day);
    const moved = !!prev && (prev.taskId ?? null) !== taskId;
    if (sameAmount && !moved) {
      skipped++;
      continue;
    }
    // R146-02: only the task has changed – change to the previous amount, without revaluation and without expense
    if (sameAmount && moved) {
      changes.push({ entryId: e.id, userId, taskId, taskTitle: e.taskTitle ?? null, day: e.day, minutes: e.minutes, rateCents: prev!.rateCents, cents: prev!.cents, delta: 0, reason: 'task', fromTaskId: prev!.taskId ?? null, oldCents: prev!.cents });
      continue;
    }
    const rate = rateFor(userId, e.day);
    if (!rate || rate === 'ambiguous') {
      missingNames.add(`${e.userName ?? '?'}${rate === 'ambiguous' ? ' (mehrdeutig)' : ''}`);
      continue;
    }
    const cents = Math.round((e.minutes * rate.cents) / 60);
    const reason = !prev ? 'new' : prev.minutes !== e.minutes ? 'minutes' : 'day';
    changes.push({ entryId: e.id, userId, taskId, taskTitle: e.taskTitle ?? null, day: e.day, minutes: e.minutes, rateCents: rate.cents, cents, delta: cents - (prev?.cents ?? 0), reason, ...(moved ? { fromTaskId: prev!.taskId ?? null, oldCents: prev!.cents } : {}) });
  }
  // N03: Bookings that are taken over, are in the period (and for the person), but are missing in this proof → Counterbooking
  const inSnap = new Set(ids);
  for (const b of booked) {
    if (inSnap.has(b.entryId) || !b.day || !covers(r, b.day, b.userId)) continue;
    if (newer.some((x) => covers(x, b.day!, b.userId)) || (b.reportNumber != null && b.reportNumber > r.number)) continue;
    changes.push({ entryId: b.entryId, userId: b.userId, taskId: b.taskId, taskTitle: null, day: b.day, minutes: 0, rateCents: b.rateCents, cents: 0, delta: -b.cents, reason: 'removed' });
  }
  const names = await userNames(q, changes.map((c) => c.userId));
  const rows = new Map<string, TimeCostPlanDto['rows'][number]>();
  let newCents = 0;
  let correctionCents = 0;
  for (const c of changes) {
    const kind = c.reason === 'new' ? 'new' : 'correction';
    if (kind === 'new') newCents += c.delta;
    else correctionCents += c.delta;
    const prev = done.get(c.entryId);
    const k = `${c.userId}|${c.reason}`;
    const row = rows.get(k) ?? { userId: c.userId, userName: c.userId ? (names.get(c.userId) ?? null) : null, minutes: 0, cents: 0, kind, reason: c.reason };
    row.minutes += c.minutes - (prev?.minutes ?? 0);
    row.cents += c.delta;
    rows.set(k, row);
  }
  // R146-02: Reclassification between tasks intelligible (“60 € from construction to dismantling”)
  const moveIds = [...new Set(changes.filter((c) => c.fromTaskId !== undefined).flatMap((c) => [c.fromTaskId, c.taskId]).filter((x): x is string => !!x))];
  const taskTitle = new Map(moveIds.length ? (await q.select({ id: schema.task.id, title: schema.task.title }).from(schema.task).where(inArray(schema.task.id, moveIds))).map((t) => [t.id, t.title]) : []);
  const moves = changes
    .filter((c) => c.fromTaskId !== undefined)
    .map((c) => ({ from: c.fromTaskId ? (taskTitle.get(c.fromTaskId) ?? null) : null, to: c.taskId ? (taskTitle.get(c.taskId) ?? c.taskTitle) : null, fromCents: c.oldCents ?? 0, toCents: c.cents }));
  // R146-02 Old stock: bookings whose costs (history) are still linked to a different task than their current allocation – only report
  const misRows = await q.execute<{ n: number }>(sql`
    select count(distinct x.entry_id)::int as n from (
      select l.entry_id from time_cost_line l join time_cost c on c.entry_id = l.entry_id
      where l.project_id = ${ctx.projectId} and l.task_id is distinct from c.task_id
      group by l.entry_id, l.task_id having sum(l.cents) <> 0) x`);
  const mis = (misRows as unknown as { n: number }[])[0];
  // N05: Old stock – do the time costs assumed and the expenses generated match? Show only, never balance
  const [lines] = await q.select({ n: sql<number>`coalesce(sum(${timeCostLine.cents}), 0)::int` }).from(timeCostLine).where(eq(timeCostLine.projectId, ctx.projectId));
  const [exp] = await q.select({ n: sql<number>`coalesce(sum(${schema.budgetExpense.amountCents}), 0)::bigint` }).from(schema.budgetExpense).where(and(eq(schema.budgetExpense.projectId, ctx.projectId), eq(schema.budgetExpense.origin, 'time')));
  const out = {
    reportId: r.id,
    reportNumber: r.number,
    rows: [...rows.values()].sort((a, b) => (a.userName ?? '').localeCompare(b.userName ?? '') || a.reason.localeCompare(b.reason)),
    newCents,
    correctionCents,
    totalCents: newCents + correctionCents,
    skipped,
    missingRates: [...missingNames].sort(),
    stale,
    mismatchCents: Number(exp?.n ?? 0) - (lines?.n ?? 0),
    moves,
    taskMismatch: mis?.n ?? 0,
  };
  return { ...out, planKey: createHash('sha256').update(JSON.stringify({ ...out, changes })).digest('hex').slice(0, 32), changes, report: r };
}

async function userNames(q: Q, ids: (string | null)[]) {
  return names(q, ids);
}

/**
 * 0.144: Evidence with still outstanding assumption of costs – so that a “later” deferred assumption can be
 * found again.
 */
export async function openCosts(ctx: TimeCtx): Promise<TimeCostOpenDto> {
  requireLead(ctx);
  const reports = await db.select({ id: timeReport.id }).from(timeReport).where(eq(timeReport.projectId, ctx.projectId)).orderBy(desc(timeReport.number)).limit(30);
  const items: TimeCostOpenDto['items'] = [];
  for (const r of reports) {
    try {
      const p = await plan(db, ctx, r.id);
      if (p.changes.length || p.missingRates.length) items.push({ reportId: p.reportId, reportNumber: p.reportNumber, totalCents: p.totalCents, missingRates: p.missingRates.length });
    } catch (e) {
      if (!(e instanceof AppError) || e.status !== 422) throw e;
    }
  }
  return { items };
}

export async function costPlan(ctx: TimeCtx, reportId: string): Promise<TimeCostPlanDto> {
  const { changes: _c, report: _r, ...p } = await plan(db, ctx, reportId);
  return p;
}

export async function transferCosts(ctx: TimeCtx, reportId: string, input: { opId: string; lineId: string; expectedPlan: string }) {
  const { opId, ...request } = input;
  return runOperation<TimeCostPlanDto & { expenseId: string | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.costs', request: { projectId: ctx.projectId, reportId, ...request } }, 201, async (tx) => {
    // one takeover per project at the moment – otherwise two simultaneous runs could count the same booking
    await tx.select({ id: schema.project.id }).from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
    const p = await plan(tx, ctx, reportId);
    const { changes, report: r, ...dto } = p;
    if (p.planKey !== input.expectedPlan) throw new AppError(409, 'plan_changed', 'Seit der Vorschau hat sich etwas geändert – bitte die neue Vorschau prüfen.', { current: dto });
    if (p.missingRates.length) throw unprocessable(`Für ${p.missingRates.join(', ')} fehlt ein eindeutiger Stundensatz.`, { rates: ['fehlt'] });
    if (!changes.length) throw unprocessable(p.stale ? 'Für diese Buchungen sind neuere Nachweise maßgeblich – bitte den neuesten übernehmen.' : 'Aus diesem Nachweis ist alles schon übernommen.');
    // Issuance only if ≠ 0 (a change of days only without a change of sentence only shows the version)
    let expenseId: string | null = null;
    if (p.totalCents !== 0) {
      expenseId = randomUUID();
      const title = p.correctionCents && !p.newCents ? `Korrektur Arbeitszeit (Nachweis Nr. ${r.number})` : `Arbeitszeit (Nachweis Nr. ${r.number})`;
      await addTimeCostExpense(tx, ctx as unknown as BudgetCtx, opId, input.lineId, { id: expenseId, title, amountCents: p.totalCents, date: r.to });
    }
    for (const c of changes) {
      // without a new edition (difference 0), the lines are attached to the previous edition of the booking – so each line remains
      // assigned to a heading (visibility, breakdown) and the sum per item unchanged
      const lineExpense = expenseId ?? (await keepExpense(tx, c.entryId));
      const base = { projectId: ctx.projectId, entryId: c.entryId, reportId, reportNumber: r.number, expenseId: lineExpense, userId: c.userId, day: c.day, rateCents: c.rateCents, createdBy: ctx.actor.id };
      if (c.fromTaskId !== undefined) {
        // R146-02: Rebooking – offsetting previous amount to the old task, assigning valid amount to new
        await tx.insert(timeCostLine).values({ ...base, id: randomUUID(), taskId: c.fromTaskId, taskTitle: null, minutes: 0, cents: -(c.oldCents ?? 0), reason: 'task' });
        await tx.insert(timeCostLine).values({ ...base, id: randomUUID(), taskId: c.taskId, taskTitle: c.taskTitle, minutes: c.minutes, cents: c.cents, reason: c.reason });
      } else await tx.insert(timeCostLine).values({ ...base, id: randomUUID(), taskId: c.taskId, taskTitle: c.taskTitle, minutes: c.minutes, cents: c.delta, reason: c.reason });
      if (c.reason === 'removed') {
        await tx.delete(timeCost).where(eq(timeCost.entryId, c.entryId));
        continue;
      }
      const row = { reportId, expenseId: expenseId ?? (await keepExpense(tx, c.entryId)), minutes: c.minutes, cents: c.cents, userId: c.userId, day: c.day, rateCents: c.rateCents, reportNumber: r.number, taskId: c.taskId, updatedAt: new Date() };
      await tx.insert(timeCost).values({ entryId: c.entryId, projectId: ctx.projectId, ...row }).onConflictDoUpdate({ target: timeCost.entryId, set: row });
    }
    return { ...dto, expenseId };
  });
}

/** Without a new edition (difference 0), the previous edition of the booking remains its reference */
async function keepExpense(tx: Tx, entryId: string): Promise<string> {
  const [c] = await tx.select({ expenseId: timeCost.expenseId }).from(timeCost).where(eq(timeCost.entryId, entryId));
  return c?.expenseId ?? '00000000-0000-0000-0000-000000000000';
}
