import { pendingTime } from '../time/costs.js';
import { healthDto } from '../projects/repository.js';
import { and, asc, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { BaselineChangeDto, BaselineDto, BudgetSumsDto, ReportDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { forbidden, idTaken, notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { ctxSees, seesIntake, seesTask, taskCondition, type Access, seesTool } from '../access/service.js';
import { pending as pendingApprovals } from '../approvals/service.js';
import * as budget from '../budget/service.js';
import { visibleTo } from '../decisions/service.js';
import { projectSettings } from '../projects/repository.js';
import { defaultZone } from '../schedule/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import type { BaselineSnapshot } from './schema.js';

/**
 * Basic plan and status report (G11, ADR 0091). Basic plan freezes deadlines, milestones and deadlines;
 * comparison and report read the same objects as everywhere and filter by the person's point of view. Guests
 * see only shared goals/risks and never budget; Basic plans can be created by management and members with
 * "edit".
 */
export type ReportCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { projectBaseline, task, projectEvent, projectGoal, goalMeasurement, projectRisk, decisionRequest, decisionRecord } = schema;
const guestOf = (ctx: ReportCtx) => ctx.role === 'guest' || !!ctx.access?.guest;
const dayDelta = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

const baselineDto = (b: typeof projectBaseline.$inferSelect): BaselineDto => ({ id: b.id, name: b.name, createdAt: b.createdAt.toISOString(), createdBy: b.createdBy, tasks: b.snapshot.tasks.length, events: b.snapshot.events.length });

export async function listBaselines(ctx: ReportCtx): Promise<BaselineDto[]> {
  if (guestOf(ctx)) return [];
  const rows = await db.select().from(projectBaseline).where(eq(projectBaseline.projectId, ctx.projectId)).orderBy(desc(projectBaseline.createdAt)).limit(50);
  return rows.map(baselineDto);
}

/** Stick to the basic plan: all deadlines/milestones/dates of the project (not only the visible ones) – the comparison filters */
export async function createBaseline(ctx: ReportCtx, input: { opId: string; id: string; name: string }) {
  const { opId, ...request } = input;
  return runOperation<BaselineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'baseline.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    if (guestOf(ctx) || !seesIntake(ctx.access)) throw forbidden('Basispläne legen Leitung und Mitglieder mit „Bearbeiten“ an.');
    const [dup] = await tx.select({ id: projectBaseline.id }).from(projectBaseline).where(eq(projectBaseline.id, input.id));
    if (dup) throw idTaken();
    const tasks = await tx
      .select({ id: task.id, title: task.title, due: task.dueDate, start: task.startDate, milestone: task.milestone, areaId: task.areaId, done: task.completedAt })
      .from(task)
      .where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), sql`(${task.dueDate} is not null or ${task.milestone})`));
    const events = await tx
      .select({ id: projectEvent.id, title: projectEvent.title, startDay: projectEvent.startDay, endDay: projectEvent.endDay, areaId: projectEvent.areaId })
      .from(projectEvent)
      .where(and(eq(projectEvent.projectId, ctx.projectId), isNull(projectEvent.cancelledAt), sql`${projectEvent.startDay} is not null`));
    const snapshot: BaselineSnapshot = { tasks: tasks.map((t) => ({ ...t, done: !!t.done })), events };
    const [b] = await tx.insert(projectBaseline).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, name: input.name, snapshot, createdBy: ctx.actor.id }).returning();
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId, entityId: ctx.projectId, payload: { id: ctx.projectId, baseline: b!.id }, meta: { action: 'baseline-created', name: b!.name } });
    return baselineDto(b!);
  });
}

/** Compare Basic Plan ↔ today, only with what the person sees today (deleted tasks only for members) */
async function changesOf(q: Q, ctx: ReportCtx, snap: BaselineSnapshot): Promise<{ changes: BaselineChangeDto[]; planned: Map<string, string | null> }> {
  const guest = guestOf(ctx);
  const ids = snap.tasks.map((t) => t.id);
  const cur = ids.length ? await q.select({ id: task.id, title: task.title, due: task.dueDate, areaId: task.areaId, done: task.completedAt, archived: task.archivedAt, milestone: task.milestone }).from(task).where(inArray(task.id, ids)) : [];
  const byId = new Map(cur.map((t) => [t.id, t]));
  const changes: BaselineChangeDto[] = [];
  const planned = new Map<string, string | null>();
  for (const p of snap.tasks) {
    const c = byId.get(p.id);
    if (c && !c.archived) {
      if (!seesTask(ctx.access, { id: c.id, areaId: c.areaId })) continue;
      planned.set(c.id, p.due);
      if (p.due === c.due) continue;
      const deltaDays = p.due && c.due ? dayDelta(p.due, c.due) : null;
      changes.push({ kind: 'task', id: c.id, title: c.title, milestone: c.milestone, planned: p.due, current: c.due, deltaDays, state: !c.due ? 'unplanned' : !p.due ? 'new' : deltaDays! > 0 ? 'later' : 'earlier', done: !!c.done });
    } else if (!guest && ctxSees(ctx, p.areaId)) {
      changes.push({ kind: 'task', id: p.id, title: p.title, milestone: p.milestone, planned: p.due, current: null, deltaDays: null, state: 'removed', done: p.done });
    }
  }
  // Newly added milestones since the base plan
  const known = new Set(ids);
  const newMs = await q.select({ id: task.id, title: task.title, due: task.dueDate, done: task.completedAt }).from(task).where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), eq(task.milestone, true), ctx.access ? taskCondition(ctx.access) : undefined));
  for (const m of newMs) if (!known.has(m.id)) changes.push({ kind: 'task', id: m.id, title: m.title, milestone: true, planned: null, current: m.due, deltaDays: null, state: 'new', done: !!m.done });
  const evIds = snap.events.map((e) => e.id);
  const evs = evIds.length ? await q.select({ id: projectEvent.id, title: projectEvent.title, startDay: projectEvent.startDay, areaId: projectEvent.areaId, cancelled: projectEvent.cancelledAt }).from(projectEvent).where(inArray(projectEvent.id, evIds)) : [];
  const evById = new Map(evs.map((e) => [e.id, e]));
  for (const p of snap.events) {
    const c = evById.get(p.id);
    if (c && !c.cancelled) {
      if (!ctxSees(ctx, c.areaId) || p.startDay === c.startDay) continue;
      const deltaDays = p.startDay && c.startDay ? dayDelta(p.startDay, c.startDay) : null;
      changes.push({ kind: 'event', id: c.id, title: c.title, milestone: false, planned: p.startDay, current: c.startDay, deltaDays, state: !c.startDay ? 'unplanned' : deltaDays! > 0 ? 'later' : 'earlier', done: false });
    } else if (ctxSees(ctx, c?.areaId ?? p.areaId)) {
      changes.push({ kind: 'event', id: p.id, title: c?.title ?? p.title, milestone: false, planned: p.startDay, current: null, deltaDays: null, state: 'removed', done: false });
    }
  }
  const order = { later: 0, removed: 1, unplanned: 2, earlier: 3, new: 4 };
  changes.sort((a, b) => Number(b.milestone) - Number(a.milestone) || order[a.state] - order[b.state] || (b.deltaDays ?? 0) - (a.deltaDays ?? 0));
  return { changes, planned };
}

export async function report(ctx: ReportCtx, baselineId?: string): Promise<ReportDto> {
  const guest = guestOf(ctx);
  const today = todayIn(defaultZone());
  const [p] = await db.select().from(schema.project).where(eq(schema.project.id, ctx.projectId));
  if (!p) throw notFound();
  const s = projectSettings(p);
  // ADR 0235: only tools that the person sees
  const tools = (s.tools as string[]).filter((x) => seesTool(ctx.access, x));
  const live = and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), ctx.access ? taskCondition(ctx.access) : undefined);
  const [c] = await db
    .select({
      open: sql<number>`count(*) filter (where ${task.completedAt} is null and ${task.parentId} is null)::int`,
      done: sql<number>`count(*) filter (where ${task.completedAt} is not null and ${task.parentId} is null)::int`,
      subOpen: sql<number>`count(*) filter (where ${task.completedAt} is null and ${task.parentId} is not null)::int`,
      subDone: sql<number>`count(*) filter (where ${task.completedAt} is not null and ${task.parentId} is not null)::int`,
      overdue: sql<number>`count(*) filter (where ${task.completedAt} is null and ${task.dueDate} < ${today})::int`,
    })
    .from(task)
    .where(live);
  // Basic plan: selected or youngest (guests: none – Basic plans are planning tools)
  let base: typeof projectBaseline.$inferSelect | undefined;
  if (!guest) {
    [base] = baselineId
      ? await db.select().from(projectBaseline).where(and(eq(projectBaseline.id, baselineId), eq(projectBaseline.projectId, ctx.projectId)))
      : await db.select().from(projectBaseline).where(eq(projectBaseline.projectId, ctx.projectId)).orderBy(desc(projectBaseline.createdAt)).limit(1);
    if (baselineId && !base) throw notFound('Diesen Basisplan gibt es nicht.');
  }
  const cmp = base ? await changesOf(db, ctx, base.snapshot) : { changes: [], planned: new Map<string, string | null>() };
  const ms = await db.select({ id: task.id, title: task.title, due: task.dueDate, done: task.completedAt }).from(task).where(and(live, eq(task.milestone, true))).orderBy(sql`${task.dueDate} asc nulls last`).limit(30);
  const milestones = ms.map((m) => {
    const planned = cmp.planned.has(m.id) ? cmp.planned.get(m.id)! : null;
    return { id: m.id, title: m.title, due: m.due, done: !!m.done, planned, deltaDays: planned && m.due ? dayDelta(planned, m.due) : null };
  });
  // Decisions (never drafts, except own)
  const dreq = (await db.select().from(decisionRequest).where(eq(decisionRequest.projectId, ctx.projectId)).orderBy(desc(decisionRequest.updatedAt)).limit(200)).filter((r) => visibleTo(r, ctx.access, ctx.actor.id) && r.state !== 'draft');
  const since = new Date(Date.now() - 30 * 86_400_000);
  const recs = dreq.length ? await db.select({ requestId: decisionRecord.requestId, at: decisionRecord.decidedAt }).from(decisionRecord).where(and(inArray(decisionRecord.requestId, dreq.map((r) => r.id)), gte(decisionRecord.decidedAt, since))) : [];
  const decided = dreq.flatMap((r) => {
    const last = recs.filter((x) => x.requestId === r.id).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    return r.state === 'decided' && last ? [{ id: r.id, title: r.question, at: last.at.toISOString() }] : [];
  });
  const approvals = await pendingApprovals(db, ctx.projectId, ctx.access);
  // Goals & Risks: Members everything in the area, guests only Shared
  const goalsOn = tools.includes('goals');
  const goalRows = goalsOn ? (await db.select().from(projectGoal).where(and(eq(projectGoal.projectId, ctx.projectId), guest ? eq(projectGoal.shared, true) : undefined)).orderBy(asc(projectGoal.dueDate))).filter((g) => ctxSees(ctx, g.areaId)) : [];
  const ms2 = goalRows.length ? await db.select().from(goalMeasurement).where(inArray(goalMeasurement.goalId, goalRows.map((g) => g.id))).orderBy(desc(goalMeasurement.date), desc(goalMeasurement.createdAt)) : [];
  const riskRows = goalsOn
    ? (await db.select().from(projectRisk).where(and(eq(projectRisk.projectId, ctx.projectId), sql`${projectRisk.state} <> 'closed'`, guest ? eq(projectRisk.shared, true) : undefined)).orderBy(desc(projectRisk.severity), desc(projectRisk.probability))).filter((r) => ctxSees(ctx, r.areaId))
    : [];
  let budgetSums: BudgetSumsDto | null = null;
  let forecast: ReportDto['pendingTime'];
  if (tools.includes('budget') && budget.seesBudget(ctx)) {
    if (tools.includes('time') && ctx.role === 'lead' && !guest && !ctx.access.preview) {
      // Both totals must see the same side of a concurrent transfer.
      [budgetSums, forecast] = await db.transaction(async tx =>
        [(await budget.overview(ctx, tx)).totals, await pendingTime(tx, ctx.projectId)] as const,
        { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } else budgetSums = (await budget.overview(ctx)).totals;
  }
  const evs = tools.includes('events')
    ? (await db.select({ id: projectEvent.id, title: projectEvent.title, startDay: projectEvent.startDay, startAt: projectEvent.startAt, timeZone: projectEvent.timeZone, areaId: projectEvent.areaId }).from(projectEvent).where(and(eq(projectEvent.projectId, ctx.projectId), isNull(projectEvent.cancelledAt), gte(projectEvent.startDay, today))).orderBy(asc(projectEvent.startDay)).limit(20))
        .filter((e) => ctxSees(ctx, e.areaId))
        .slice(0, 5)
    : [];
  return {
    generatedAt: new Date().toISOString(),
    today,
    guestView: guest,
    canBaseline: !guest && seesIntake(ctx.access),
    project: { name: p.name, phase: s.phase, health: guest && ctx.access?.guest && !ctx.access.full ? null : s.health ? healthDto(p.id, s.health) : null, purpose: s.purpose, startDate: s.startDate, endDate: s.endDate },
    tasks: { open: c?.open ?? 0, done: c?.done ?? 0, subOpen: c?.subOpen ?? 0, subDone: c?.subDone ?? 0, overdue: c?.overdue ?? 0 },
    milestones,
    baseline: base ? { id: base.id, name: base.name, createdAt: base.createdAt.toISOString() } : null,
    changes: cmp.changes,
    decisions: { open: dreq.filter((r) => r.state === 'open').map((r) => ({ id: r.id, title: r.question, due: r.dueDate })), decided },
    approvalsPending: approvals.n,
    goals: goalRows.map((g) => ({ id: g.id, title: g.title, unit: g.unit, baseline: g.baseline, target: g.target, current: ms2.find((m) => m.goalId === g.id)?.value ?? null, state: g.state as ReportDto['goals'][number]['state'] })),
    risks: riskRows.map((r) => ({ id: r.id, title: r.title, probability: r.probability, severity: r.severity, state: r.state as ReportDto['risks'][number]['state'], reviewDue: !!r.nextReview && r.nextReview < today })),
    budget: budgetSums,
    ...(forecast ? { pendingTime: forecast } : {}),
    events: evs.map((e) => ({ id: e.id, title: e.title, startDay: e.startDay!, startTime: e.startAt ? new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: e.timeZone }).format(e.startAt) : null })),
  };
}
