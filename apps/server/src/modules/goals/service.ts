import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { GoalDto, GoalsDto, GoalState, MeasurementDto, RiskDto, RiskReviewDto, RiskState, TaskDto } from '@werft/contracts';
import { todayIn } from '@werft/domain';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaOf, ctxSees, seesIntake, type Access } from '../access/service.js';
import { addLinkTx } from '../links/service.js';
import { touchActivity } from '../projects/repository.js';
import { defaultZone } from '../schedule/service.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';

/**
 * Ziele & Risiken (W6/G11 Register, ADR 0084). Lesen: Leitung und Mitglieder (jede Stufe) im eigenen Bereich – Gäste
 * nie. Schreiben: Stufe „Bearbeiten“. Erledigte Maßnahmen ändern weder den Stand eines Ziels noch eines Risikos; den
 * setzt eine Person ausdrücklich. Messwerte und Prüfungen werden nur angefügt (Historie).
 */
export type GoalsCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { projectGoal, goalMeasurement, projectRisk, riskReview, contentLink, task } = schema;
type Goal = typeof projectGoal.$inferSelect;
type Risk = typeof projectRisk.$inferSelect;
type Kind = 'goal' | 'risk';
type Action = 'goal-created' | 'goal-measured' | 'goal-state' | 'risk-created' | 'risk-reviewed';
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
const LEVEL = ['', 'niedrig', 'mittel', 'hoch'];
const GOAL_STATE_TEXT: Record<GoalState, string> = { open: 'offen', achieved: 'erreicht', missed: 'verfehlt', dropped: 'verworfen' };
const RISK_STATE_TEXT: Record<RiskState, string> = { open: 'offen', watching: 'in Beobachtung', closed: 'geschlossen' };

function requireRead(ctx: GoalsCtx) {
  if (ctx.access?.guest) throw forbidden('Ziele und Risiken sehen nur Leitung und Mitglieder.');
}
function requireWrite(ctx: GoalsCtx) {
  if (!seesIntake(ctx.access)) throw forbidden('Ziele und Risiken pflegen Leitung und Mitglieder mit „Bearbeiten“.');
}

/** Maßnahmen = verknüpfte, nicht archivierte Aufgaben: erledigt / gesamt */
async function measuresOf(q: Q, kind: Kind, ids: string[]) {
  const m = new Map<string, { done: number; total: number }>();
  if (!ids.length) return m;
  const rows = await q
    .select({ a: contentLink.aKind, aId: contentLink.aId, b: contentLink.bKind, bId: contentLink.bId, done: task.completedAt })
    .from(contentLink)
    .innerJoin(task, or(and(eq(contentLink.aKind, 'task'), eq(task.id, contentLink.aId)), and(eq(contentLink.bKind, 'task'), eq(task.id, contentLink.bId))))
    .where(and(or(and(eq(contentLink.aKind, kind), inArray(contentLink.aId, ids)), and(eq(contentLink.bKind, kind), inArray(contentLink.bId, ids))), isNull(task.archivedAt)));
  for (const r of rows) {
    const id = r.a === kind ? r.aId : r.bId;
    const cur = m.get(id) ?? { done: 0, total: 0 };
    cur.total++;
    if (r.done) cur.done++;
    m.set(id, cur);
  }
  return m;
}

const measurementDto = (x: typeof goalMeasurement.$inferSelect): MeasurementDto => ({ id: x.id, value: x.value, date: x.date, note: x.note, createdBy: x.createdBy, createdAt: x.createdAt.toISOString() });
const reviewDto = (x: typeof riskReview.$inferSelect): RiskReviewDto => ({ id: x.id, probability: x.probability, severity: x.severity, state: x.state as RiskState, nextReview: x.nextReview, note: x.note, reviewedBy: x.reviewedBy, reviewedAt: x.reviewedAt.toISOString() });

async function goalsDto(q: Q, rows: Goal[]): Promise<GoalDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((g) => g.id);
  const ms = await q.select().from(goalMeasurement).where(inArray(goalMeasurement.goalId, ids)).orderBy(desc(goalMeasurement.date), desc(goalMeasurement.createdAt));
  const measures = await measuresOf(q, 'goal', ids);
  return rows.map((g) => {
    const list = ms.filter((x) => x.goalId === g.id).map(measurementDto);
    return {
      id: g.id,
      projectId: g.projectId,
      areaId: g.areaId,
      title: g.title,
      criterion: g.criterion,
      unit: g.unit,
      baseline: g.baseline,
      target: g.target,
      dueDate: g.dueDate,
      ownerId: g.ownerId,
      note: g.note,
      state: g.state as GoalState,
      stateReason: g.stateReason,
      shared: g.shared,
      current: list[0] ?? null,
      measurements: list,
      measures: measures.get(g.id) ?? { done: 0, total: 0 },
      version: g.version,
    };
  });
}

async function risksDto(q: Q, rows: Risk[]): Promise<RiskDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const rs = await q.select().from(riskReview).where(inArray(riskReview.riskId, ids)).orderBy(desc(riskReview.reviewedAt));
  const measures = await measuresOf(q, 'risk', ids);
  const today = todayIn(defaultZone());
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    title: r.title,
    cause: r.cause,
    event: r.event,
    impact: r.impact,
    probability: r.probability,
    severity: r.severity,
    state: r.state as RiskState,
    ownerId: r.ownerId,
    nextReview: r.nextReview,
    shared: r.shared,
    reviewDue: r.state !== 'closed' && !!r.nextReview && r.nextReview < today,
    reviews: rs.filter((x) => x.riskId === r.id).map(reviewDto),
    measures: measures.get(r.id) ?? { done: 0, total: 0 },
    version: r.version,
  }));
}

export async function register(ctx: GoalsCtx): Promise<GoalsDto> {
  requireRead(ctx);
  const goals = (await db.select().from(projectGoal).where(eq(projectGoal.projectId, ctx.projectId)).orderBy(asc(projectGoal.dueDate), asc(projectGoal.createdAt))).filter((g) => ctxSees(ctx, g.areaId));
  const risks = (await db.select().from(projectRisk).where(eq(projectRisk.projectId, ctx.projectId)).orderBy(asc(projectRisk.state), desc(projectRisk.severity), desc(projectRisk.probability), asc(projectRisk.createdAt))).filter((r) => ctxSees(ctx, r.areaId));
  return { canEdit: seesIntake(ctx.access), goals: await goalsDto(db, goals), risks: await risksDto(db, risks) };
}

async function emit(tx: Tx, ctx: GoalsCtx, opId: string, kind: Kind, row: { id: string; areaId: string | null; title: string }, action?: Action, excerpt?: string) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: kind === 'goal' ? 'goal.changed' : 'risk.changed', actorId: ctx.actor.id, opId, entityId: row.id, payload: { id: row.id }, area: row.areaId, meta: action ? { action, title: row.title, ...(excerpt ? { excerpt } : {}) } : undefined });
  await touchActivity(tx, ctx.projectId);
}

async function checkArea(tx: Tx, ctx: GoalsCtx, areaId: string | null | undefined) {
  if (!areaId) return null;
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

async function checkOwner(tx: Tx, ctx: GoalsCtx, userId: string | null | undefined) {
  if (!userId) return null;
  const [m] = await tx.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, userId)));
  if (!m || m.role === 'guest') throw unprocessable('Verantwortlich sein kann nur ein Mitglied des Projekts.', { ownerId: ['kein Mitglied'] });
  return userId;
}

async function lockGoal(tx: Tx, ctx: GoalsCtx, id: string) {
  const [g] = await tx.select().from(projectGoal).where(and(eq(projectGoal.id, id), eq(projectGoal.projectId, ctx.projectId))).for('update');
  if (!g || !ctxSees(ctx, g.areaId)) throw notFound('Dieses Ziel gibt es nicht (mehr).');
  return g;
}

async function lockRisk(tx: Tx, ctx: GoalsCtx, id: string) {
  const [r] = await tx.select().from(projectRisk).where(and(eq(projectRisk.id, id), eq(projectRisk.projectId, ctx.projectId))).for('update');
  if (!r || !ctxSees(ctx, r.areaId)) throw notFound('Dieses Risiko gibt es nicht (mehr).');
  return r;
}

/* ---------- Ziele ---------- */

type GoalFields = { shared?: boolean; title: string; criterion?: string | null; unit?: string | null; baseline?: number | null; target?: number | null; dueDate?: string | null; ownerId?: string | null; note?: string | null };

export async function createGoal(ctx: GoalsCtx, input: GoalFields & { opId: string; id: string; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<GoalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'goal.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireWrite(ctx);
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: projectGoal.id }).from(projectGoal).where(eq(projectGoal.id, input.id));
    if (dup) throw idTaken();
    const [g] = await tx
      .insert(projectGoal)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, title: input.title, criterion: input.criterion ?? null, unit: input.unit ?? null, baseline: input.baseline ?? null, target: input.target ?? null, dueDate: input.dueDate ?? null, ownerId: await checkOwner(tx, ctx, input.ownerId), note: input.note ?? null, createdBy: ctx.actor.id })
      .returning();
    await emit(tx, ctx, opId, 'goal', g!, 'goal-created');
    return (await goalsDto(tx, [g!]))[0]!;
  });
}

export async function updateGoal(ctx: GoalsCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<GoalFields & { state: GoalState }>; reason?: string }) {
  const { opId, ...request } = input;
  return runOperation<GoalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'goal.update', request: { id, ...request } }, 200, async (tx) => {
    requireWrite(ctx);
    const g = await lockGoal(tx, ctx, id);
    if (g.version !== input.expectedVersion) throw versionConflict((await goalsDto(tx, [g]))[0]);
    const p = input.patch;
    if (p.ownerId !== undefined) await checkOwner(tx, ctx, p.ownerId);
    const stateChanged = p.state !== undefined && p.state !== g.state;
    const [u] = await tx
      .update(projectGoal)
      .set({ ...p, ...(stateChanged ? { stateReason: input.reason?.trim() || null } : {}), version: g.version + 1, updatedAt: new Date() })
      .where(eq(projectGoal.id, id))
      .returning();
    await emit(tx, ctx, opId, 'goal', u!, stateChanged ? 'goal-state' : undefined, stateChanged ? [`${GOAL_STATE_TEXT[g.state as GoalState]} → ${GOAL_STATE_TEXT[u!.state as GoalState]}`, input.reason?.trim()].filter(Boolean).join(' – ') : undefined);
    return (await goalsDto(tx, [u!]))[0]!;
  });
}

const numText = (v: number, unit: string | null) => `${v.toLocaleString('de-DE')}${unit ? ` ${unit}` : ''}`;

export async function addMeasurement(ctx: GoalsCtx, goalId: string, input: { opId: string; id: string; value: number; date: string; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<GoalDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'goal.measure', request: { goalId, ...request } }, 201, async (tx) => {
    requireWrite(ctx);
    const g = await lockGoal(tx, ctx, goalId);
    const [dup] = await tx.select({ id: goalMeasurement.id }).from(goalMeasurement).where(eq(goalMeasurement.id, input.id));
    if (dup) throw idTaken();
    await tx.insert(goalMeasurement).values({ id: input.id, goalId, value: input.value, date: input.date, note: input.note ?? null, createdBy: ctx.actor.id });
    const [u] = await tx
      .update(projectGoal)
      .set({ version: g.version + 1, updatedAt: new Date() })
      .where(eq(projectGoal.id, goalId))
      .returning();
    await emit(tx, ctx, opId, 'goal', u!, 'goal-measured', numText(input.value, g.unit));
    return (await goalsDto(tx, [u!]))[0]!;
  });
}

/* ---------- Risiken ---------- */

type RiskFields = { shared?: boolean; title: string; cause?: string | null; event?: string | null; impact?: string | null; ownerId?: string | null; nextReview?: string | null };

export async function createRisk(ctx: GoalsCtx, input: RiskFields & { opId: string; id: string; probability: number; severity: number; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<RiskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'risk.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireWrite(ctx);
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: projectRisk.id }).from(projectRisk).where(eq(projectRisk.id, input.id));
    if (dup) throw idTaken();
    const [r] = await tx
      .insert(projectRisk)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, title: input.title, cause: input.cause ?? null, event: input.event ?? null, impact: input.impact ?? null, probability: input.probability, severity: input.severity, ownerId: await checkOwner(tx, ctx, input.ownerId), nextReview: input.nextReview ?? null, createdBy: ctx.actor.id })
      .returning();
    // erste Einschätzung steht in der Historie
    await tx.insert(riskReview).values({ riskId: r!.id, probability: r!.probability, severity: r!.severity, state: r!.state, nextReview: r!.nextReview, note: null, reviewedBy: ctx.actor.id });
    await emit(tx, ctx, opId, 'risk', r!, 'risk-created');
    return (await risksDto(tx, [r!]))[0]!;
  });
}

export async function updateRisk(ctx: GoalsCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<RiskFields> }) {
  const { opId, ...request } = input;
  return runOperation<RiskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'risk.update', request: { id, ...request } }, 200, async (tx) => {
    requireWrite(ctx);
    const r = await lockRisk(tx, ctx, id);
    if (r.version !== input.expectedVersion) throw versionConflict((await risksDto(tx, [r]))[0]);
    if (input.patch.ownerId !== undefined) await checkOwner(tx, ctx, input.patch.ownerId);
    const [u] = await tx
      .update(projectRisk)
      .set({ ...input.patch, version: r.version + 1, updatedAt: new Date() })
      .where(eq(projectRisk.id, id))
      .returning();
    await emit(tx, ctx, opId, 'risk', u!);
    return (await risksDto(tx, [u!]))[0]!;
  });
}

/** Prüfung: Einschätzung und Stand neu – auch unverändert ein Eintrag („geprüft, bleibt“) */
export async function reviewRisk(ctx: GoalsCtx, id: string, input: { opId: string; expectedVersion: number; probability: number; severity: number; state: RiskState; nextReview?: string | null; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<RiskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'risk.review', request: { id, ...request } }, 200, async (tx) => {
    requireWrite(ctx);
    const r = await lockRisk(tx, ctx, id);
    if (r.version !== input.expectedVersion) throw versionConflict((await risksDto(tx, [r]))[0]);
    const nextReview = input.nextReview !== undefined ? input.nextReview : r.nextReview;
    await tx.insert(riskReview).values({ riskId: id, probability: input.probability, severity: input.severity, state: input.state, nextReview, note: input.note?.trim() || null, reviewedBy: ctx.actor.id });
    const [u] = await tx
      .update(projectRisk)
      .set({ probability: input.probability, severity: input.severity, state: input.state, nextReview, version: r.version + 1, updatedAt: new Date() })
      .where(eq(projectRisk.id, id))
      .returning();
    const excerpt = [`Wahrscheinlichkeit ${LEVEL[input.probability]}, Auswirkung ${LEVEL[input.severity]}, ${RISK_STATE_TEXT[input.state]}`, input.note?.trim()].filter(Boolean).join(' – ');
    await emit(tx, ctx, opId, 'risk', u!, 'risk-reviewed', excerpt);
    return (await risksDto(tx, [u!]))[0]!;
  });
}

/* ---------- Maßnahmen ---------- */

/** Maßnahme als Aufgabe mit Herkunft – ihr Abschluss ändert den Stand von Ziel/Risiko nicht */
export async function addMeasure(ctx: GoalsCtx, kind: Kind, id: string, input: { opId: string; title: string; listId?: string; safeList?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: `${kind}.measure`, request: { id, ...request } }, 201, async (tx) => {
    requireWrite(ctx);
    const row = kind === 'goal' ? await lockGoal(tx, ctx, id) : await lockRisk(tx, ctx, id);
    const t = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}) }, { areaId: row.areaId, createList: !!input.safeList });
    const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
    await addLinkTx(tx, ctx, opId, { kind, id }, { kind: 'task', id: t.id }, [row.areaId, ta?.areaId ?? null], true);
    return t;
  });
}

export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(projectGoal)
    .set({ areaId: to, version: sql`${projectGoal.version} + 1` })
    .where(and(eq(projectGoal.projectId, projectId), eq(projectGoal.areaId, from)));
  await tx
    .update(projectRisk)
    .set({ areaId: to, version: sql`${projectRisk.version} + 1` })
    .where(and(eq(projectRisk.projectId, projectId), eq(projectRisk.areaId, from)));
}
