import { and, asc, desc, eq, gte, inArray, isNull, lte, max, sql } from 'drizzle-orm';
import type { TimeEntryDto, TimeOverviewDto, TimeReportDto, TimerDto, TimeState, TimeSummaryRow } from '@werft/contracts';
import { todayIn, utcToZoned } from '@werft/domain';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { seesTask, type Access } from '../access/service.js';
import { defaultZone } from '../schedule/service.js';
import { checkQuota } from './quota.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * Zeit & Nachweise (W6/G07, ADR 0085). Zeiten sind persönlich: jede Person sieht und pflegt ihre eigenen, die
 * Projektleitung sieht alle und gibt Nachweise frei. Gäste erfassen keine Zeit. Ereignisse tragen nur Kennungen und
 * erscheinen nie im Verlauf. Ein freigegebener Nachweis ist eine eingefrorene Fassung (Trigger verbietet Ändern).
 */
export type TimeCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { timeEntry, timeEntryChange, timeTimer, timeReport, task, user } = schema;
type Entry = typeof timeEntry.$inferSelect;
type Snapshot = { entries: (TimeReportDto['entries'][number] & { userId?: string })[]; totalMinutes: number; fingerprint: string };

const isLead = (ctx: TimeCtx) => ctx.role === 'lead';
function requireMember(ctx: TimeCtx) {
  if (ctx.access?.guest || ctx.role === 'guest') throw forbidden('Zeiten erfassen Leitung und Mitglieder des Projekts.');
}

async function emitTime(tx: Tx, ctx: TimeCtx, opId: string, id: string) {
  // kein Inhaltsereignis, keine Bedeutung (meta) – nur „neu laden“
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'time.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { id } });
}

async function names(q: Q, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, string>();
  if (want.length) for (const u of await q.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, want))) m.set(u.id, u.name);
  return m;
}

/** Aufgabentitel nur für sichtbare Aufgaben */
async function taskTitles(q: Q, ctx: TimeCtx, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, string>();
  if (want.length)
    for (const t of await q.select({ id: task.id, title: task.title, areaId: task.areaId }).from(task).where(and(inArray(task.id, want), eq(task.projectId, ctx.projectId))))
      if (seesTask(ctx.access, { id: t.id, areaId: t.areaId })) m.set(t.id, t.title);
  return m;
}

async function entriesDto(q: Q, ctx: TimeCtx, rows: Entry[]): Promise<TimeEntryDto[]> {
  if (!rows.length) return [];
  const n = await names(q, rows.map((r) => r.userId));
  const titles = await taskTitles(q, ctx, rows.map((r) => r.taskId));
  const ch = await q
    .select({ entryId: timeEntryChange.entryId, n: sql<number>`count(*)::int` })
    .from(timeEntryChange)
    .where(inArray(timeEntryChange.entryId, rows.map((r) => r.id)))
    .groupBy(timeEntryChange.entryId);
  const corr = new Map(ch.map((c) => [c.entryId, c.n]));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    userId: r.userId,
    userName: n.get(r.userId) ?? null,
    day: r.day,
    minutes: r.minutes,
    taskId: r.taskId && titles.has(r.taskId) ? r.taskId : null,
    // 0.131 (R04): nach dem Verschieben der Aufgabe bleibt ihr damaliger Name lesbar
    taskTitle: r.taskId ? (titles.get(r.taskId) ?? null) : r.taskLabel ? `${r.taskLabel} (verschoben)` : null,
    activity: r.activity,
    note: r.note,
    state: r.state as TimeState,
    corrections: corr.get(r.id) ?? 0,
    version: r.version,
  }));
}

function summarize(entries: TimeEntryDto[], keyOf: (e: TimeEntryDto) => [string, string]): TimeSummaryRow[] {
  const m = new Map<string, TimeSummaryRow>();
  for (const e of entries) {
    const [key, label] = keyOf(e);
    const row = m.get(key) ?? { key, label, draftMinutes: 0, submittedMinutes: 0 };
    if (e.state === 'draft') row.draftMinutes += e.minutes;
    else row.submittedMinutes += e.minutes;
    m.set(key, row);
  }
  return [...m.values()].sort((a, b) => b.draftMinutes + b.submittedMinutes - (a.draftMinutes + a.submittedMinutes) || a.label.localeCompare(b.label, 'de'));
}

/* ---------- Nachweis-Fassung ---------- */

async function snapshotOf(q: Q, ctx: TimeCtx, range: { from: string; to: string; userId: string | null }): Promise<Snapshot> {
  const rows = await q
    .select()
    .from(timeEntry)
    .where(and(eq(timeEntry.projectId, ctx.projectId), eq(timeEntry.state, 'submitted'), gte(timeEntry.day, range.from), lte(timeEntry.day, range.to), range.userId ? eq(timeEntry.userId, range.userId) : undefined))
    .orderBy(asc(timeEntry.day), asc(timeEntry.createdAt));
  const n = await names(q, rows.map((r) => r.userId));
  // Nachweis: Aufgabentitel aus Sicht der Leitung (sie gibt frei)
  const titles = new Map<string, string>();
  const tIds = [...new Set(rows.map((r) => r.taskId).filter((x): x is string => !!x))];
  if (tIds.length) for (const t of await q.select({ id: task.id, title: task.title }).from(task).where(inArray(task.id, tIds))) titles.set(t.id, t.title);
  const entries = rows.map((r) => ({ id: r.id, userId: r.userId, userName: n.get(r.userId) ?? null, day: r.day, minutes: r.minutes, taskId: r.taskId, taskTitle: r.taskId ? (titles.get(r.taskId) ?? null) : null, activity: r.activity, note: r.note }));
  const fingerprint = rows.map((r) => `${r.id}:${r.day}:${r.minutes}:${r.taskId ?? ''}:${r.activity ?? ''}:${r.note ?? ''}`).join('|');
  return { entries, totalMinutes: rows.reduce((s, r) => s + r.minutes, 0), fingerprint };
}

async function reportsDto(q: Q, ctx: TimeCtx, rows: (typeof timeReport.$inferSelect)[]): Promise<TimeReportDto[]> {
  const n = await names(q, rows.map((r) => r.userId));
  const out: TimeReportDto[] = [];
  for (const r of rows) {
    const snap = r.snapshot as Snapshot;
    const now = await snapshotOf(q, ctx, { from: r.from, to: r.to, userId: r.userId });
    out.push({
      id: r.id,
      number: r.number,
      from: r.from,
      to: r.to,
      userId: r.userId,
      userName: r.userId ? (n.get(r.userId) ?? null) : null,
      releasedBy: r.releasedBy,
      releasedAt: r.releasedAt.toISOString(),
      note: r.note,
      totalMinutes: snap.totalMinutes,
      entries: snap.entries,
      changedSince: now.fingerprint !== snap.fingerprint,
      supersededBy: rows.find((x) => x.supersedesId === r.id)?.id ?? null,
    });
  }
  return out;
}

/* ---------- Lesen ---------- */

async function timerDto(q: Q, ctx: TimeCtx): Promise<TimerDto | null> {
  const [t] = await q.select().from(timeTimer).where(and(eq(timeTimer.projectId, ctx.projectId), eq(timeTimer.userId, ctx.actor.id)));
  if (!t) return null;
  const titles = await taskTitles(q, ctx, [t.taskId]);
  return { projectId: t.projectId, taskId: t.taskId, taskTitle: t.taskId ? (titles.get(t.taskId) ?? null) : null, activity: t.activity, startedAt: t.startedAt.toISOString() };
}

export async function overview(ctx: TimeCtx, range: { from?: string; to?: string; taskId?: string }): Promise<TimeOverviewDto> {
  requireMember(ctx);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const today = todayIn(defaultZone());
  const from = range.from && day.test(range.from) ? range.from : `${today.slice(0, 7)}-01`;
  const to = range.to && day.test(range.to) ? range.to : today;
  const lead = isLead(ctx);
  const rows = await db
    .select()
    .from(timeEntry)
    .where(and(eq(timeEntry.projectId, ctx.projectId), gte(timeEntry.day, from), lte(timeEntry.day, to), lead ? undefined : eq(timeEntry.userId, ctx.actor.id), range.taskId ? eq(timeEntry.taskId, range.taskId) : undefined))
    .orderBy(desc(timeEntry.day), desc(timeEntry.createdAt))
    .limit(2000);
  const entries = await entriesDto(db, ctx, rows);
  const reportRows = await db
    .select()
    .from(timeReport)
    .where(and(eq(timeReport.projectId, ctx.projectId), lead ? undefined : eq(timeReport.userId, ctx.actor.id)))
    .orderBy(desc(timeReport.number))
    .limit(50);
  const acts = await db
    .selectDistinct({ a: timeEntry.activity })
    .from(timeEntry)
    .where(and(eq(timeEntry.projectId, ctx.projectId), sql`${timeEntry.activity} is not null`))
    .limit(50);
  return {
    lead,
    entries,
    timer: await timerDto(db, ctx),
    byPerson: summarize(entries, (e) => [e.userId, e.userName ?? '?']),
    byActivity: summarize(entries, (e) => [e.activity ?? '', e.activity ?? '']),
    byTask: summarize(entries, (e) => [e.taskId ?? '', e.taskTitle ?? '']),
    reports: await reportsDto(db, ctx, reportRows),
    activities: acts.map((x) => x.a!).sort((a, b) => a.localeCompare(b, 'de')),
  };
}

/* ---------- Buchungen ---------- */

async function checkTask(tx: Tx, ctx: TimeCtx, taskId: string | null | undefined) {
  if (!taskId) return null;
  const [t] = await tx.select({ id: task.id, projectId: task.projectId, areaId: task.areaId, archivedAt: task.archivedAt }).from(task).where(eq(task.id, taskId));
  if (!t || t.projectId !== ctx.projectId || t.archivedAt || !seesTask(ctx.access, { id: t.id, areaId: t.areaId })) throw unprocessable('Diese Aufgabe gibt es nicht (mehr).', { taskId: ['unbekannt'] });
  return taskId;
}

function checkDay(d: string) {
  // Zukunft höchstens bis morgen (Zeitzonen) – Zeiten erfasst man für geleistete Arbeit
  const tomorrow = new Date(Date.now() + 36 * 3600000).toISOString().slice(0, 10);
  if (d > tomorrow) throw unprocessable('Zeiten lassen sich nicht für die Zukunft erfassen.', { day: ['Zukunft'] });
}

async function insertEntry(tx: Tx, ctx: TimeCtx, input: { id: string; day: string; minutes: number; taskId?: string | null; activity?: string | null; note?: string | null; state?: TimeState }) {
  checkDay(input.day);
  const [dup] = await tx.select({ id: timeEntry.id }).from(timeEntry).where(eq(timeEntry.id, input.id));
  if (dup) throw idTaken();
  const [e] = await tx
    .insert(timeEntry)
    .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, userId: ctx.actor.id, taskId: await checkTask(tx, ctx, input.taskId), day: input.day, minutes: input.minutes, activity: input.activity || null, note: input.note || null, state: input.state ?? 'draft' })
    .returning();
  // ADR 0344: hour budget of the month – warn the leads when a threshold is crossed
  await checkQuota(tx, ctx, input.day);
  return e!;
}

export async function createEntry(ctx: TimeCtx, input: { opId: string; id: string; day: string; minutes: number; taskId?: string | null; activity?: string | null; note?: string | null; state: TimeState }) {
  const { opId, ...request } = input;
  return runOperation<TimeEntryDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireMember(ctx);
    const e = await insertEntry(tx, ctx, input);
    await emitTime(tx, ctx, opId, e.id);
    return (await entriesDto(tx, ctx, [e]))[0]!;
  });
}

async function lockEntry(tx: Tx, ctx: TimeCtx, id: string) {
  const [e] = await tx.select().from(timeEntry).where(and(eq(timeEntry.id, id), eq(timeEntry.projectId, ctx.projectId))).for('update');
  if (!e || (e.userId !== ctx.actor.id && !isLead(ctx))) throw notFound('Diese Buchung gibt es nicht (mehr).');
  return e;
}

const facts = (e: Pick<Entry, 'day' | 'minutes' | 'taskId' | 'activity' | 'note' | 'state'>) => ({ day: e.day, minutes: e.minutes, taskId: e.taskId, activity: e.activity, note: e.note, state: e.state });

export async function updateEntry(ctx: TimeCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ day: string; minutes: number; taskId: string | null; activity: string | null; note: string | null; state: TimeState }>; reason?: string }) {
  const { opId, ...request } = input;
  return runOperation<TimeEntryDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.update', request: { id, ...request } }, 200, async (tx) => {
    requireMember(ctx);
    const e = await lockEntry(tx, ctx, id);
    if (e.version !== input.expectedVersion) throw versionConflict((await entriesDto(tx, ctx, [e]))[0]);
    const p = input.patch;
    if (p.day) checkDay(p.day);
    if (p.taskId !== undefined) await checkTask(tx, ctx, p.taskId);
    const next = { ...facts(e), ...p, ...(p.activity !== undefined ? { activity: p.activity || null } : {}), ...(p.note !== undefined ? { note: p.note || null } : {}) };
    // Eingereicht: jede Änderung (auch zurück zum Entwurf) nur mit Grund, festgehalten alt → neu
    if (e.state === 'submitted' && JSON.stringify(facts(e)) !== JSON.stringify(next)) {
      if (!input.reason?.trim()) throw unprocessable('Eingereichte Zeiten korrigierst du mit Grund.', { reason: ['fehlt'] });
      await tx.insert(timeEntryChange).values({ entryId: id, projectId: ctx.projectId, before: facts(e), after: next, reason: input.reason.trim(), changedBy: ctx.actor.id });
    }
    const [u] = await tx
      .update(timeEntry)
      .set({ ...next, version: e.version + 1, updatedAt: new Date() })
      .where(eq(timeEntry.id, id))
      .returning();
    if (p.minutes !== undefined || p.day) await checkQuota(tx, ctx, u!.day);
    await emitTime(tx, ctx, opId, id);
    return (await entriesDto(tx, ctx, [u!]))[0]!;
  });
}

export async function removeEntry(ctx: TimeCtx, id: string, input: { opId: string; reason?: string }) {
  const { opId, ...request } = input;
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.remove', request: { id, ...request } }, 200, async (tx) => {
    requireMember(ctx);
    const e = await lockEntry(tx, ctx, id);
    if (e.state === 'submitted') {
      if (!input.reason?.trim()) throw unprocessable('Eingereichte Zeiten löschst du mit Grund.', { reason: ['fehlt'] });
      await tx.insert(timeEntryChange).values({ entryId: id, projectId: ctx.projectId, before: facts(e), after: null, reason: input.reason.trim(), changedBy: ctx.actor.id });
    }
    await tx.delete(timeEntry).where(eq(timeEntry.id, id));
    await emitTime(tx, ctx, opId, id);
    return { id };
  });
}

/** Alle eigenen Entwürfe im Zeitraum einreichen */
export async function submitDrafts(ctx: TimeCtx, input: { opId: string; from: string; to: string }) {
  const { opId, ...request } = input;
  return runOperation<{ count: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.submit', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    requireMember(ctx);
    const rows = await tx
      .update(timeEntry)
      .set({ state: 'submitted', version: sql`${timeEntry.version} + 1`, updatedAt: new Date() })
      .where(and(eq(timeEntry.projectId, ctx.projectId), eq(timeEntry.userId, ctx.actor.id), eq(timeEntry.state, 'draft'), gte(timeEntry.day, input.from), lte(timeEntry.day, input.to)))
      .returning({ id: timeEntry.id });
    if (rows.length) await emitTime(tx, ctx, opId, rows[0]!.id);
    return { count: rows.length };
  });
}

/* ---------- Timer ---------- */

export async function startTimer(ctx: TimeCtx, input: { opId: string; taskId?: string | null; activity?: string | null; switch?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ timer: TimerDto; stopped: TimeEntryDto | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.timer.start', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    requireMember(ctx);
    const taskId = await checkTask(tx, ctx, input.taskId);
    const [cur] = await tx.select().from(timeTimer).where(and(eq(timeTimer.projectId, ctx.projectId), eq(timeTimer.userId, ctx.actor.id))).for('update');
    let stopped: TimeEntryDto | null = null;
    if (cur) {
      // Doppelstart (zweites Gerät, Doppelklick): derselbe Gegenstand = derselbe Timer
      if ((cur.taskId ?? null) === taskId && (cur.activity ?? null) === (input.activity || null)) return { timer: (await timerDto(tx, ctx))!, stopped: null };
      if (!input.switch) throw unprocessable(`Es läuft schon ein Timer (seit ${utcToZoned(cur.startedAt, defaultZone()).time} Uhr). Wechseln stoppt ihn und legt einen Entwurf an.`, { timer: ['läuft'] });
      stopped = await stopTx(tx, ctx, cur, undefined);
    }
    await tx.insert(timeTimer).values({ projectId: ctx.projectId, userId: ctx.actor.id, taskId, activity: input.activity || null });
    await emitTime(tx, ctx, opId, ctx.projectId);
    return { timer: (await timerDto(tx, ctx))!, stopped };
  });
}

async function stopTx(tx: Tx, ctx: TimeCtx, cur: typeof timeTimer.$inferSelect, minutes: number | undefined) {
  const ran = Math.max(1, Math.ceil((Date.now() - cur.startedAt.getTime()) / 60000));
  // Unterbrechung (Timer vergessen): über 12 Stunden nur mit ausdrücklich bestätigter Dauer
  if (minutes === undefined && ran > 12 * 60) throw unprocessable(`Der Timer lief ${Math.floor(ran / 60)} Stunden. Bitte die tatsächliche Dauer angeben.`, { minutes: ['bestätigen'] });
  await tx.delete(timeTimer).where(and(eq(timeTimer.projectId, cur.projectId), eq(timeTimer.userId, cur.userId)));
  const e = await insertEntry(tx, ctx, { id: crypto.randomUUID(), day: utcToZoned(cur.startedAt, defaultZone()).day, minutes: Math.min(minutes ?? ran, 1440), taskId: cur.taskId, activity: cur.activity, state: 'draft' });
  return (await entriesDto(tx, ctx, [e]))[0]!;
}

/**
 * ADR 0122: Projekt wird archiviert – laufende Timer aller Personen enden; die Zeit bis jetzt (höchstens zwölf Stunden)
 * bleibt als Entwurf der jeweiligen Person erhalten. Kein Verlauf (Zeiten sind persönlich).
 */
export async function stopProjectTimers(tx: Tx, workspaceId: string, projectId: string, actorId: string, opId: string) {
  const rows = await tx.select().from(timeTimer).where(eq(timeTimer.projectId, projectId)).for('update');
  for (const cur of rows) {
    const ran = Math.max(1, Math.ceil((Date.now() - cur.startedAt.getTime()) / 60000));
    const [t] = cur.taskId ? await tx.select({ archivedAt: task.archivedAt }).from(task).where(eq(task.id, cur.taskId)) : [];
    await tx.insert(timeEntry).values({ id: crypto.randomUUID(), workspaceId, projectId, userId: cur.userId, taskId: t && !t.archivedAt ? cur.taskId : null, day: utcToZoned(cur.startedAt, defaultZone()).day, minutes: Math.min(ran, 12 * 60), activity: cur.activity, note: 'Beim Archivieren des Projekts beendet', state: 'draft' });
    await tx.delete(timeTimer).where(and(eq(timeTimer.projectId, projectId), eq(timeTimer.userId, cur.userId)));
  }
  if (rows.length) await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId, type: 'time.changed', actorId, opId, entityId: projectId, payload: { id: projectId } });
}

/**
 * 0.131 (Nachprüfung 0.130.2 R04): Aufgaben verlassen das Projekt – laufende Timer an ihnen enden in derselben
 * Transaktion, die Zeit bis jetzt bleibt als Entwurf im Quellprojekt (mit dem Namen der Aufgabe). Gespeicherte Zeiten
 * verlieren nur den Aufgabenbezug, nicht ihre Herkunft. Gesperrt wie jedes Stoppen (`for update`), daher nie doppelt.
 */
export async function releaseTasks(tx: Tx, workspaceId: string, projectId: string, tasks: { id: string; label: string }[], actorId: string, opId: string) {
  if (!tasks.length) return 0;
  const ids = tasks.map((t) => t.id);
  const label = new Map(tasks.map((t) => [t.id, t.label]));
  const rows = await tx.select().from(timeTimer).where(and(eq(timeTimer.projectId, projectId), inArray(timeTimer.taskId, ids))).for('update');
  for (const cur of rows) {
    const ran = Math.max(1, Math.ceil((Date.now() - cur.startedAt.getTime()) / 60000));
    await tx.insert(timeEntry).values({ id: crypto.randomUUID(), workspaceId, projectId, userId: cur.userId, taskId: null, taskLabel: label.get(cur.taskId!) ?? null, day: utcToZoned(cur.startedAt, defaultZone()).day, minutes: Math.min(ran, 12 * 60), activity: cur.activity, note: 'Beim Verschieben der Aufgabe beendet', state: 'draft' });
    await tx.delete(timeTimer).where(and(eq(timeTimer.projectId, projectId), eq(timeTimer.userId, cur.userId)));
  }
  for (const t of tasks) await tx.update(timeEntry).set({ taskId: null, taskLabel: sql`coalesce(${timeEntry.taskLabel}, ${t.label})` }).where(and(eq(timeEntry.projectId, projectId), eq(timeEntry.taskId, t.id)));
  await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId, type: 'time.changed', actorId, opId, entityId: projectId, payload: { id: projectId } });
  return rows.length;
}

export async function stopTimer(ctx: TimeCtx, input: { opId: string; minutes?: number; discard?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ entry: TimeEntryDto | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.timer.stop', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    requireMember(ctx);
    const [cur] = await tx.select().from(timeTimer).where(and(eq(timeTimer.projectId, ctx.projectId), eq(timeTimer.userId, ctx.actor.id))).for('update');
    if (!cur) throw unprocessable('Es läuft kein Timer.');
    if (input.discard) {
      await tx.delete(timeTimer).where(and(eq(timeTimer.projectId, cur.projectId), eq(timeTimer.userId, cur.userId)));
      await emitTime(tx, ctx, opId, ctx.projectId);
      return { entry: null };
    }
    const entry = await stopTx(tx, ctx, cur, input.minutes);
    await emitTime(tx, ctx, opId, entry.id);
    return { entry };
  });
}

/* ---------- Nachweise ---------- */

export async function releaseReport(ctx: TimeCtx, input: { opId: string; id: string; from: string; to: string; userId?: string | null; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<TimeReportDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'time.report', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    if (!isLead(ctx)) throw forbidden('Nachweise gibt die Projektleitung frei.');
    if (input.to < input.from) throw unprocessable('Das Ende liegt vor dem Beginn.', { to: ['vor Beginn'] });
    // Nummern je Projekt fortlaufend – Projekt sperren
    await tx.select({ id: schema.project.id }).from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
    const [dup] = await tx.select({ id: timeReport.id }).from(timeReport).where(eq(timeReport.id, input.id));
    if (dup) throw idTaken();
    const userId = input.userId ?? null;
    const snap = await snapshotOf(tx, ctx, { from: input.from, to: input.to, userId });
    const [prev] = await tx
      .select({ id: timeReport.id })
      .from(timeReport)
      .where(and(eq(timeReport.projectId, ctx.projectId), eq(timeReport.from, input.from), eq(timeReport.to, input.to), userId ? eq(timeReport.userId, userId) : isNull(timeReport.userId)))
      .orderBy(desc(timeReport.number))
      .limit(1);
    // N03 (0.141): ein leerer Nachweis ist zulässig, wenn er etwas berichtigt – eine frühere Fassung ersetzt oder schon
    // übernommene Kosten im Zeitraum betrifft (letzte Buchung entfernt → Gegenbuchung möglich)
    if (!snap.entries.length) {
      const [booked] = await tx
        .select({ id: schema.timeCost.entryId })
        .from(schema.timeCost)
        .where(and(eq(schema.timeCost.projectId, ctx.projectId), gte(schema.timeCost.day, input.from), lte(schema.timeCost.day, input.to), userId ? eq(schema.timeCost.userId, userId) : undefined))
        .limit(1);
      if (!prev && !booked) throw unprocessable('Im Zeitraum gibt es keine eingereichten Zeiten.');
    }
    const [n] = await tx.select({ n: max(timeReport.number) }).from(timeReport).where(eq(timeReport.projectId, ctx.projectId));
    const [r] = await tx
      .insert(timeReport)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, number: (n?.n ?? 0) + 1, userId, from: input.from, to: input.to, snapshot: snap, note: input.note ?? null, supersedesId: prev?.id ?? null, releasedBy: ctx.actor.id })
      .returning();
    await emitTime(tx, ctx, opId, r!.id);
    return (await reportsDto(tx, ctx, [r!]))[0]!;
  });
}
