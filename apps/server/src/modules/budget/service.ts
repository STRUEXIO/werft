import { signal } from '../automations/signal.js';
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { BudgetBasis, BudgetDto, BudgetLineDto, BudgetSumsDto, CommitmentDto, ExpenseCreatedDto, ExpenseDto, ExpenseTimeBreakdownDto, TaskCostsDto } from '@werft/contracts';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaOf, ctxSees, seesIntake, seesTask, type Access, seesData } from '../access/service.js';
import { addLinkTx } from '../links/service.js';
import { getProject, touchActivity } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * Budget & Kosten (W6/G08 Stufe 1, ADR 0082). Plan → Zusage → Ist, in Cent und einer Projektwährung. Sichtbar nur
 * für Leitung und Mitglieder mit „Bearbeiten“ (wie der Eingang) und nur im eigenen Bereich – nie für Gäste. Kein
 * Zahlungsverkehr, keine Rechnungsstellung: Werft hält fest, was geplant, zugesagt und angefallen ist.
 */
export type BudgetCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { budgetLine, budgetCommitment, budgetExpense } = schema;
type Line = typeof budgetLine.$inferSelect;
type Commitment = typeof budgetCommitment.$inferSelect;
type Expense = typeof budgetExpense.$inferSelect;
type Action = 'budget-line-created' | 'budget-line-updated' | 'budget-commitment' | 'budget-commitment-cancelled' | 'budget-expense' | 'budget-expense-corrected';
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
export const CURRENCY = 'EUR';

// ADR 0237: Leitung und „Bearbeiten“ (sofern nicht abgewählt); Gäste nur ausdrücklich, dann nur lesen
export const seesBudget = (ctx: { access?: Access }) => seesData(ctx.access, 'budget');
function requireBudget(ctx: BudgetCtx) {
  if (!seesBudget(ctx)) throw forbidden('Budget und Kosten sehen nur Leitung, Mitglieder mit „Bearbeiten“ und ausdrücklich freigegebene Gäste.');
}

const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: CURRENCY });
export const formatCents = (c: number) => euro.format(c / 100);

/* ---------- Summen ---------- */

/** offen = Zusage − bereits realisiert (nie negativ); verfügbar = Plan − Ist − offene Zusagen */
export function sumsOf(planCents: number, commitments: Pick<CommitmentDto, 'amountCents' | 'openCents' | 'cancelled'>[], expenses: Pick<ExpenseDto, 'amountCents'>[]): BudgetSumsDto {
  const active = commitments.filter((c) => !c.cancelled);
  const committedCents = active.reduce((s, c) => s + c.amountCents, 0);
  const openCommittedCents = active.reduce((s, c) => s + c.openCents, 0);
  const actualCents = expenses.reduce((s, e) => s + e.amountCents, 0);
  return { planCents, committedCents, openCommittedCents, actualCents, availableCents: planCents - actualCents - openCommittedCents };
}

function addSums(a: BudgetSumsDto, b: BudgetSumsDto): BudgetSumsDto {
  return {
    planCents: a.planCents + b.planCents,
    committedCents: a.committedCents + b.committedCents,
    openCommittedCents: a.openCommittedCents + b.openCommittedCents,
    actualCents: a.actualCents + b.actualCents,
    availableCents: a.availableCents + b.availableCents,
  };
}
const ZERO: BudgetSumsDto = { planCents: 0, committedCents: 0, openCommittedCents: 0, actualCents: 0, availableCents: 0 };

const expenseDto = (e: Expense, names: Map<string, string>, tasks: Map<string, string> = new Map()): ExpenseDto => ({
  id: e.id,
  lineId: e.lineId,
  commitmentId: e.commitmentId,
  title: e.title,
  amountCents: e.amountCents,
  date: e.date,
  receiptFileId: e.receiptFileId,
  receiptName: e.receiptFileId ? (names.get(e.receiptFileId) ?? null) : null,
  taskId: e.taskId,
  taskTitle: e.taskId ? (tasks.get(e.taskId) ?? null) : null,
  origin: e.origin ?? null,
  version: e.version,
});

function commitmentDto(c: Commitment, expenses: Expense[], names: Map<string, string>, tasks: Map<string, string> = new Map()): CommitmentDto {
  const realizedCents = expenses.filter((e) => e.commitmentId === c.id).reduce((s, e) => s + e.amountCents, 0);
  return {
    id: c.id,
    lineId: c.lineId,
    title: c.title,
    vendor: c.vendor,
    amountCents: c.amountCents,
    realizedCents,
    openCents: c.cancelled ? 0 : Math.max(0, c.amountCents - realizedCents),
    date: c.date,
    fileId: c.fileId,
    fileName: c.fileId ? (names.get(c.fileId) ?? null) : null,
    taskId: c.taskId,
    taskTitle: c.taskId ? (tasks.get(c.taskId) ?? null) : null,
    cancelled: c.cancelled,
    version: c.version,
  };
}

function lineDto(l: Line, commitments: Commitment[], expenses: Expense[], names: Map<string, string>, tasks: Map<string, string> = new Map(), linked: BudgetLineDto['tasks'] = [], allocatedCents = 0): BudgetLineDto {
  const cs = commitments.map((c) => commitmentDto(c, expenses, names, tasks));
  const es = expenses.map((e) => expenseDto(e, names, tasks));
  return {
    id: l.id,
    projectId: l.projectId,
    areaId: l.areaId,
    title: l.title,
    category: l.category,
    planCents: l.planCents,
    responsibleId: l.responsibleId,
    periodStart: l.periodStart,
    periodEnd: l.periodEnd,
    note: l.note,
    version: l.version,
    sums: sumsOf(l.planCents, cs, es),
    commitments: cs,
    expenses: es,
    tasks: linked,
    allocatedCents,
  };
}

/** ADR 0116: Titel sichtbarer Aufgaben (Aufgaben-genaue Sicht) */
async function visibleTaskTitles(q: Q, ctx: BudgetCtx, ids: (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, string>();
  if (!want.length) return m;
  const rows = await q.select({ id: schema.task.id, title: schema.task.title, areaId: schema.task.areaId }).from(schema.task).where(and(eq(schema.task.projectId, ctx.projectId), inArray(schema.task.id, want), isNull(schema.task.archivedAt)));
  for (const r of rows) if (!ctx.access || seesTask(ctx.access, r)) m.set(r.id, r.title);
  return m;
}

/** ADR 0116: Verknüpfungen Position ↔ Aufgabe (content_link, beide Richtungen) */
async function linkedTaskIds(q: Q, projectId: string, lineIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!lineIds.length) return out;
  const cl = schema.contentLink;
  const rows = await q
    .select({ aKind: cl.aKind, aId: cl.aId, bKind: cl.bKind, bId: cl.bId })
    .from(cl)
    .where(and(eq(cl.projectId, projectId), or(and(eq(cl.aKind, 'budget'), inArray(cl.aId, lineIds), eq(cl.bKind, 'task')), and(eq(cl.bKind, 'budget'), inArray(cl.bId, lineIds), eq(cl.aKind, 'task')))));
  for (const r of rows) {
    const [line, t] = r.aKind === 'budget' ? [r.aId, r.bId] : [r.bId, r.aId];
    out.set(line, [...(out.get(line) ?? []), t]);
  }
  return out;
}

/** Dateinamen nur für Dateien, die der Kontext sieht (nicht gelöscht, Ordnerbereich sichtbar) */
async function visibleFiles(q: Q, ctx: BudgetCtx, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, string>();
  if (!want.length) return m;
  const rows = await q
    .select({ id: schema.file.id, name: schema.file.name, areaId: schema.folder.areaId })
    .from(schema.file)
    .leftJoin(schema.folder, eq(schema.folder.id, schema.file.folderId))
    .where(and(eq(schema.file.projectId, ctx.projectId), inArray(schema.file.id, want), isNull(schema.file.deletedAt)));
  for (const r of rows) if (ctxSees(ctx, r.areaId)) m.set(r.id, r.name);
  return m;
}

async function requireFile(q: Q, ctx: BudgetCtx, id: string | null | undefined, field: string) {
  if (!id) return;
  if (!(await visibleFiles(q, ctx, [id])).has(id)) throw unprocessable('Diese Datei gibt es in der Ablage des Projekts nicht (mehr).', { [field]: ['unbekannt'] });
}

async function linesDto(q: Q, ctx: BudgetCtx, lines: Line[]): Promise<BudgetLineDto[]> {
  if (!lines.length) return [];
  const ids = lines.map((l) => l.id);
  const cs = await q.select().from(budgetCommitment).where(inArray(budgetCommitment.lineId, ids)).orderBy(asc(budgetCommitment.date), asc(budgetCommitment.createdAt));
  const es = await q.select().from(budgetExpense).where(inArray(budgetExpense.lineId, ids)).orderBy(asc(budgetExpense.date), asc(budgetExpense.createdAt));
  const names = await visibleFiles(q, ctx, [...cs.map((c) => c.fileId), ...es.map((e) => e.receiptFileId)]);
  const links = await linkedTaskIds(q, ctx.projectId, ids);
  const tasks = await visibleTaskTitles(q, ctx, [...cs.map((c) => c.taskId), ...es.map((e) => e.taskId), ...[...links.values()].flat()]);
  // ADR 0139: Anteile je Aufgabe; die Summe zählt auch verborgene Aufgaben (sonst sähe die Position falsch frei aus)
  const allocs = await q.select().from(schema.budgetAllocation).where(inArray(schema.budgetAllocation.lineId, ids));
  const share = new Map(allocs.map((a) => [`${a.lineId}:${a.taskId}`, a]));
  return lines.map((l) =>
    lineDto(
      l,
      cs.filter((c) => c.lineId === l.id),
      es.filter((e) => e.lineId === l.id),
      names,
      tasks,
      (links.get(l.id) ?? []).filter((id) => tasks.has(id)).map((id) => ({ id, title: tasks.get(id)!, shareCents: share.get(`${l.id}:${id}`)?.cents ?? null, shareNote: share.get(`${l.id}:${id}`)?.note ?? null })),
      allocs.filter((a) => a.lineId === l.id).reduce((n, a) => n + a.cents, 0),
    ),
  );
}

async function basisOf(q: Q, projectId: string): Promise<BudgetBasis> {
  return (await getProject(q, projectId))?.settings?.budgetBasis ?? 'gross';
}

export async function overview(ctx: BudgetCtx): Promise<BudgetDto> {
  requireBudget(ctx);
  const rows = (await db.select().from(budgetLine).where(eq(budgetLine.projectId, ctx.projectId)).orderBy(asc(budgetLine.category), asc(budgetLine.createdAt))).filter((l) => ctxSees(ctx, l.areaId));
  const lines = await linesDto(db, ctx, rows);
  return { currency: CURRENCY, basis: await basisOf(db, ctx.projectId), lines, totals: lines.reduce((s, l) => addSums(s, l.sums), ZERO) };
}

async function lockLine(tx: Tx, ctx: BudgetCtx, id: string) {
  const [l] = await tx.select().from(budgetLine).where(and(eq(budgetLine.id, id), eq(budgetLine.projectId, ctx.projectId))).for('update');
  if (!l || !ctxSees(ctx, l.areaId)) throw notFound('Diese Position gibt es nicht (mehr).');
  return l;
}

async function emitBudget(tx: Tx, ctx: BudgetCtx, opId: string, line: Line, action?: Action, title?: string, excerpt?: string) {
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'budget.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: line.id,
    payload: { lineId: line.id },
    area: line.areaId,
    meta: action ? { action, title: title ?? line.title, ...(excerpt ? { excerpt } : {}) } : undefined,
  });
  await touchActivity(tx, ctx.projectId);
}

async function oneLine(tx: Tx, ctx: BudgetCtx, id: string) {
  const [l] = await tx.select().from(budgetLine).where(eq(budgetLine.id, id));
  return (await linesDto(tx, ctx, [l!]))[0]!;
}

async function checkResponsible(tx: Tx, ctx: BudgetCtx, userId: string | null | undefined) {
  if (!userId) return;
  const [m] = await tx.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, userId)));
  if (!m || m.role === 'guest') throw unprocessable('Verantwortlich sein kann nur ein Mitglied des Projekts.', { responsibleId: ['kein Mitglied'] });
}

function checkPeriod(start: string | null | undefined, end: string | null | undefined) {
  if (start && end && end < start) throw unprocessable('Das Ende liegt vor dem Beginn.', { periodEnd: ['vor Beginn'] });
}

/* ---------- Positionen ---------- */

type LineInput = { title: string; category?: string | null; planCents: number; responsibleId?: string | null; periodStart?: string | null; periodEnd?: string | null; note?: string | null };

export async function createLine(ctx: BudgetCtx, input: LineInput & { opId: string; id: string; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.line.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requireBudget(ctx);
    let areaId: string | null = null;
    if (input.areaId) {
      const at = await areaOf(tx, 'area', input.areaId);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, input.areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
      areaId = input.areaId;
    }
    const [dup] = await tx.select({ id: budgetLine.id }).from(budgetLine).where(eq(budgetLine.id, input.id));
    if (dup) throw idTaken();
    await checkResponsible(tx, ctx, input.responsibleId);
    checkPeriod(input.periodStart, input.periodEnd);
    const [l] = await tx
      .insert(budgetLine)
      .values({
        id: input.id,
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        areaId,
        title: input.title,
        category: input.category || null,
        planCents: input.planCents,
        currency: CURRENCY,
        responsibleId: input.responsibleId ?? null,
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
        note: input.note ?? null,
        createdBy: ctx.actor.id,
      })
      .returning();
    await emitBudget(tx, ctx, opId, l!, 'budget-line-created', undefined, formatCents(l!.planCents));
    return lineDto(l!, [], [], new Map());
  });
}

export async function updateLine(ctx: BudgetCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<LineInput> }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.line.update', request: { id, ...request } }, 200, async (tx) => {
    requireBudget(ctx);
    const l = await lockLine(tx, ctx, id);
    if (l.version !== input.expectedVersion) throw versionConflict(await oneLine(tx, ctx, id));
    const p = input.patch;
    if (p.responsibleId !== undefined) await checkResponsible(tx, ctx, p.responsibleId);
    checkPeriod(p.periodStart !== undefined ? p.periodStart : l.periodStart, p.periodEnd !== undefined ? p.periodEnd : l.periodEnd);
    const [u] = await tx
      .update(budgetLine)
      .set({ ...p, ...(p.category !== undefined ? { category: p.category || null } : {}), version: l.version + 1, updatedAt: new Date() })
      .where(eq(budgetLine.id, id))
      .returning();
    const excerpt = p.planCents !== undefined && p.planCents !== l.planCents ? `Plan ${formatCents(l.planCents)} → ${formatCents(p.planCents)}` : undefined;
    await emitBudget(tx, ctx, opId, u!, 'budget-line-updated', undefined, excerpt);
    return oneLine(tx, ctx, id);
  });
}

/** Nur leere Positionen lassen sich löschen – Zusagen und Ist-Kosten bleiben nachvollziehbar */
export async function removeLine(ctx: BudgetCtx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.line.remove', request: { id } }, 200, async (tx) => {
    requireBudget(ctx);
    const l = await lockLine(tx, ctx, id);
    const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(budgetCommitment).where(eq(budgetCommitment.lineId, id));
    const [e] = await tx.select({ n: sql<number>`count(*)::int` }).from(budgetExpense).where(eq(budgetExpense.lineId, id));
    if ((c?.n ?? 0) + (e?.n ?? 0) > 0) throw unprocessable('Positionen mit Zusagen oder Ist-Kosten lassen sich nicht löschen.', { id: ['nicht leer'] });
    await tx.delete(budgetLine).where(eq(budgetLine.id, id));
    await emitBudget(tx, ctx, opId, l);
    return { id };
  });
}

/* ---------- Zusagen ---------- */

export async function createCommitment(ctx: BudgetCtx, lineId: string, input: { opId: string; id: string; title: string; vendor?: string | null; amountCents: number; date: string; fileId?: string | null; taskId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.commitment.create', request: { lineId, ...request } }, 201, async (tx) => {
    requireBudget(ctx);
    const l = await lockLine(tx, ctx, lineId);
    const [dup] = await tx.select({ id: budgetCommitment.id }).from(budgetCommitment).where(eq(budgetCommitment.id, input.id));
    if (dup) throw idTaken();
    await requireFile(tx, ctx, input.fileId, 'fileId');
    await requireTask(tx, ctx, input.taskId);
    await tx.insert(budgetCommitment).values({ id: input.id, projectId: ctx.projectId, lineId, title: input.title, vendor: input.vendor || null, amountCents: input.amountCents, date: input.date, fileId: input.fileId ?? null, taskId: input.taskId ?? null, createdBy: ctx.actor.id });
    if (input.taskId) await addLinkTx(tx, ctx, opId, { kind: 'budget', id: lineId }, { kind: 'task', id: input.taskId }, [l.areaId, await taskArea(tx, input.taskId)]);
    // ADR 0100 (A11 Budget prüfen): neue Zusage
    await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'budget.commitment', target: { kind: 'commitment', id: input.id }, key: `${input.id}:1`, actorId: ctx.actor.id });
    await emitBudget(tx, ctx, opId, l, 'budget-commitment', input.title, formatCents(input.amountCents));
    return oneLine(tx, ctx, lineId);
  });
}

async function lockCommitment(tx: Tx, ctx: BudgetCtx, id: string) {
  const [c] = await tx.select().from(budgetCommitment).where(and(eq(budgetCommitment.id, id), eq(budgetCommitment.projectId, ctx.projectId))).for('update');
  if (!c) throw notFound('Diese Zusage gibt es nicht (mehr).');
  const l = await lockLine(tx, ctx, c.lineId);
  return { c, l };
}

export async function updateCommitment(ctx: BudgetCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ title: string; vendor: string | null; amountCents: number; date: string; fileId: string | null; cancelled: boolean }>; reason?: string }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.commitment.update', request: { id, ...request } }, 200, async (tx) => {
    requireBudget(ctx);
    const { c, l } = await lockCommitment(tx, ctx, id);
    if (c.version !== input.expectedVersion) throw versionConflict(await oneLine(tx, ctx, l.id));
    const p = input.patch;
    if (p.fileId !== undefined) await requireFile(tx, ctx, p.fileId, 'fileId');
    await tx
      .update(budgetCommitment)
      .set({ ...p, ...(p.vendor !== undefined ? { vendor: p.vendor || null } : {}), version: c.version + 1, updatedAt: new Date() })
      .where(eq(budgetCommitment.id, id));
    const cancelled = p.cancelled === true && !c.cancelled;
    // A11: nur erhöhte Zusagen prüfen lassen (nie bei Senkung oder Storno)
    if (p.amountCents !== undefined && p.amountCents > c.amountCents && !c.cancelled && !p.cancelled) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'budget.commitment', target: { kind: 'commitment', id }, key: `${id}:${c.version + 1}`, actorId: ctx.actor.id });
    const amount = p.amountCents !== undefined && p.amountCents !== c.amountCents ? `${formatCents(c.amountCents)} → ${formatCents(p.amountCents)}` : null;
    const excerpt = [amount, input.reason].filter(Boolean).join(' – ') || undefined;
    await emitBudget(tx, ctx, opId, l, cancelled ? 'budget-commitment-cancelled' : 'budget-line-updated', p.title ?? c.title, excerpt);
    return oneLine(tx, ctx, l.id);
  });
}

/* ---------- Ist-Kosten ---------- */

async function checkCommitment(tx: Tx, lineId: string, commitmentId: string | null | undefined) {
  if (!commitmentId) return;
  const [c] = await tx.select().from(budgetCommitment).where(eq(budgetCommitment.id, commitmentId));
  if (!c || c.lineId !== lineId) throw unprocessable('Diese Zusage gehört nicht zu der Position.', { commitmentId: ['unbekannt'] });
  if (c.cancelled) throw unprocessable('Diese Zusage ist storniert.', { commitmentId: ['storniert'] });
}

/** Derselbe Beleg zählt nur einmal – projektweit */
async function checkReceipt(tx: Tx, ctx: BudgetCtx, fileId: string | null | undefined, except: string) {
  if (!fileId) return;
  await requireFile(tx, ctx, fileId, 'receiptFileId');
  const [dup] = await tx
    .select({ id: budgetExpense.id, title: budgetExpense.title })
    .from(budgetExpense)
    .where(and(eq(budgetExpense.projectId, ctx.projectId), eq(budgetExpense.receiptFileId, fileId), ne(budgetExpense.id, except)));
  if (dup) throw unprocessable(`Dieser Beleg ist schon erfasst („${dup.title}“).`, { receiptFileId: ['doppelt'] });
}

export async function createExpense(ctx: BudgetCtx, lineId: string, input: { opId: string; id: string; title: string; amountCents: number; date: string; receiptFileId?: string | null; commitmentId?: string | null; taskId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<ExpenseCreatedDto & { line: BudgetLineDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.expense.create', request: { lineId, ...request } }, 201, async (tx) => {
    requireBudget(ctx);
    const l = await lockLine(tx, ctx, lineId);
    const [dup] = await tx.select({ id: budgetExpense.id }).from(budgetExpense).where(eq(budgetExpense.id, input.id));
    if (dup) throw idTaken();
    await checkCommitment(tx, lineId, input.commitmentId);
    await checkReceipt(tx, ctx, input.receiptFileId, input.id);
    await requireTask(tx, ctx, input.taskId);
    const similar = await tx
      .select({ id: budgetExpense.id, title: budgetExpense.title })
      .from(budgetExpense)
      .where(and(eq(budgetExpense.lineId, lineId), eq(budgetExpense.amountCents, input.amountCents), eq(budgetExpense.date, input.date)))
      .limit(5);
    const [e] = await tx
      .insert(budgetExpense)
      .values({ id: input.id, projectId: ctx.projectId, lineId, commitmentId: input.commitmentId ?? null, title: input.title, amountCents: input.amountCents, date: input.date, receiptFileId: input.receiptFileId ?? null, taskId: input.taskId ?? null, createdBy: ctx.actor.id })
      .returning();
    if (input.taskId) await addLinkTx(tx, ctx, opId, { kind: 'budget', id: lineId }, { kind: 'task', id: input.taskId }, [l.areaId, await taskArea(tx, input.taskId)]);
    await emitBudget(tx, ctx, opId, l, 'budget-expense', input.title, formatCents(input.amountCents));
    const line = await oneLine(tx, ctx, lineId);
    return { expense: line.expenses.find((x) => x.id === e!.id)!, similar, line };
  });
}

/** Korrektur immer mit Grund; der Verlauf hält alt → neu fest */
export async function updateExpense(ctx: BudgetCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ title: string; amountCents: number; date: string; receiptFileId: string | null; commitmentId: string | null }>; reason: string }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.expense.update', request: { id, ...request } }, 200, async (tx) => {
    requireBudget(ctx);
    const [e] = await tx.select().from(budgetExpense).where(and(eq(budgetExpense.id, id), eq(budgetExpense.projectId, ctx.projectId))).for('update');
    if (!e) throw notFound('Diese Ausgabe gibt es nicht (mehr).');
    const l = await lockLine(tx, ctx, e.lineId);
    if (e.version !== input.expectedVersion) throw versionConflict(await oneLine(tx, ctx, l.id));
    const p = input.patch;
    // N05 (0.141): Zeitkosten haben EINE führende Korrektur – die Zeit. Ein frei überschriebener Betrag liefe neben der
    // Übernahmehistorie her und würde spätere Differenzen verfälschen.
    if (e.origin === 'time' && p.amountCents !== undefined && p.amountCents !== e.amountCents)
      throw unprocessable('Diesen Betrag hat Werft aus freigegebenen Zeiten übernommen. Korrigiere die Zeit und übernimm den neuen Nachweis – oder lege eine eigene Ausgabe als Budgetanpassung an.', { amountCents: ['aus Zeitkosten'] });
    if (p.commitmentId !== undefined) await checkCommitment(tx, l.id, p.commitmentId);
    if (p.receiptFileId !== undefined) await checkReceipt(tx, ctx, p.receiptFileId, id);
    await tx
      .update(budgetExpense)
      .set({ ...p, version: e.version + 1, updatedAt: new Date() })
      .where(eq(budgetExpense.id, id));
    const changes: string[] = [];
    if (p.amountCents !== undefined && p.amountCents !== e.amountCents) changes.push(`${formatCents(e.amountCents)} → ${formatCents(p.amountCents)}`);
    if (p.date !== undefined && p.date !== e.date) changes.push(`${e.date} → ${p.date}`);
    if (p.title !== undefined && p.title !== e.title) changes.push(`„${e.title}“ → „${p.title}“`);
    await emitBudget(tx, ctx, opId, l, 'budget-expense-corrected', p.title ?? e.title, [...changes, `Grund: ${input.reason}`].join(' · '));
    return oneLine(tx, ctx, l.id);
  });
}

/** Auswahl für Beleg/Angebot: sichtbare Dateien der Ablage, neueste zuerst */
export async function fileChoices(ctx: BudgetCtx, query?: string) {
  requireBudget(ctx);
  const q = query?.trim();
  const rows = await db
    .select({ id: schema.file.id, name: schema.file.name, areaId: schema.folder.areaId })
    .from(schema.file)
    .leftJoin(schema.folder, eq(schema.folder.id, schema.file.folderId))
    .where(and(eq(schema.file.projectId, ctx.projectId), isNull(schema.file.deletedAt), q ? ilike(schema.file.name, `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`) : undefined))
    .orderBy(desc(schema.file.updatedAt))
    .limit(60);
  return rows.filter((r) => ctxSees(ctx, r.areaId)).slice(0, 30).map((r) => ({ id: r.id, name: r.name }));
}

/* ---------- Einstellungen ---------- */

export async function setBasis(ctx: BudgetCtx, input: { opId: string; basis: BudgetBasis }) {
  return runOperation<{ basis: BudgetBasis }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'budget.settings', request: { projectId: ctx.projectId, basis: input.basis } }, 200, async (tx) => {
    if (ctx.role !== 'lead') throw forbidden('Das darf nur die Projektleitung.');
    const [row] = await tx.select().from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
    if (!row) throw notFound();
    await tx
      .update(schema.project)
      .set({ settings: { ...(row.settings ?? {}), budgetBasis: input.basis }, version: row.version + 1 })
      .where(eq(schema.project.id, row.id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'budget.changed', actorId: ctx.actor.id, opId: input.opId, entityId: row.id, payload: { basis: input.basis }, area: null });
    return { basis: input.basis };
  });
}

export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(budgetLine)
    .set({ areaId: to, version: sql`${budgetLine.version} + 1` })
    .where(and(eq(budgetLine.projectId, projectId), eq(budgetLine.areaId, from)));
}

/* ---------- ADR 0116: Kosten an Aufgaben ---------- */

async function requireTask(q: Q, ctx: BudgetCtx, taskId: string | null | undefined) {
  if (!taskId) return;
  const [t] = await q.select({ id: schema.task.id, areaId: schema.task.areaId }).from(schema.task).where(and(eq(schema.task.id, taskId), eq(schema.task.projectId, ctx.projectId), isNull(schema.task.archivedAt)));
  if (!t || (ctx.access && !seesTask(ctx.access, t))) throw unprocessable('Diese Aufgabe gibt es nicht (mehr).', { taskId: ['unbekannt'] });
}

async function taskArea(q: Q, taskId: string): Promise<string | null> {
  return (await q.select({ a: schema.task.areaId }).from(schema.task).where(eq(schema.task.id, taskId)))[0]?.a ?? null;
}

/**
 * Kosten einer Aufgabe: Positionen, die mit ihr verknüpft sind oder Zusagen/Ausgaben für sie haben – dieselben Datensätze
 * wie im Budget, Summen je Position (eine Position an zwei Aufgaben zählt nie doppelt). Nur für Budget-Berechtigte.
 */
export async function taskCosts(ctx: BudgetCtx, taskId: string): Promise<TaskCostsDto> {
  requireBudget(ctx);
  const links = schema.contentLink;
  const linked = (
    await db
      .select({ aKind: links.aKind, aId: links.aId, bKind: links.bKind, bId: links.bId })
      .from(links)
      .where(and(eq(links.projectId, ctx.projectId), or(and(eq(links.aKind, 'task'), eq(links.aId, taskId), eq(links.bKind, 'budget')), and(eq(links.bKind, 'task'), eq(links.bId, taskId), eq(links.aKind, 'budget')))))
  ).map((r) => (r.aKind === 'budget' ? r.aId : r.bId));
  const fromC = (await db.select({ l: budgetCommitment.lineId }).from(budgetCommitment).where(and(eq(budgetCommitment.projectId, ctx.projectId), eq(budgetCommitment.taskId, taskId)))).map((r) => r.l);
  const fromE = (await db.select({ l: budgetExpense.lineId }).from(budgetExpense).where(and(eq(budgetExpense.projectId, ctx.projectId), eq(budgetExpense.taskId, taskId)))).map((r) => r.l);
  const ids = [...new Set([...linked, ...fromC, ...fromE])];
  const rows = ids.length ? (await db.select().from(budgetLine).where(and(eq(budgetLine.projectId, ctx.projectId), inArray(budgetLine.id, ids))).orderBy(asc(budgetLine.category), asc(budgetLine.createdAt))).filter((l) => ctxSees(ctx, l.areaId)) : [];
  const lines = await linesDto(db, ctx, rows);
  // 0.144: übernommene Arbeitszeit dieser Aufgabe – aus dem Verlauf der Zeitkosten (dieselbe Herkunft wie im Budget).
  // R146-01 (0.147): nur Beiträge, deren Budgetposition die Person sieht – je Buchungszeile über Ausgabe → Position;
  // ohne erkennbare Position (Altbestand) zählt der Beitrag nicht. Keine ungefilterte Summe, keine Differenz.
  const tl = schema.timeCostLine;
  const tc = schema.timeCost;
  const visible = (areaId: string | null | undefined, lineId: string | null | undefined) => !!lineId && ctxSees(ctx, areaId ?? null);
  const lineRows = await db
    .select({ entryId: tl.entryId, cents: tl.cents, lineId: budgetLine.id, areaId: budgetLine.areaId })
    .from(tl)
    .leftJoin(budgetExpense, eq(budgetExpense.id, tl.expenseId))
    .leftJoin(budgetLine, eq(budgetLine.id, budgetExpense.lineId))
    .where(and(eq(tl.projectId, ctx.projectId), eq(tl.taskId, taskId)));
  const shown = lineRows.filter((r) => visible(r.areaId, r.lineId));
  // Dauer nur für Buchungen, deren Kosten vollständig sichtbar sind – sonst ließe sich aus Dauer und Betrag Verborgenes ableiten
  const partly = new Set(lineRows.filter((r) => r.cents !== 0 && !visible(r.areaId, r.lineId)).map((r) => r.entryId));
  const minuteRows = await db
    .select({ entryId: tc.entryId, minutes: tc.minutes })
    .from(tc)
    .where(and(eq(tc.projectId, ctx.projectId), eq(tc.taskId, taskId)));
  const time = shown.length ? { cents: shown.reduce((n, r) => n + r.cents, 0), minutes: minuteRows.filter((r) => !partly.has(r.entryId) && shown.some((x) => x.entryId === r.entryId)).reduce((n, r) => n + r.minutes, 0) } : null;
  return { currency: CURRENCY, basis: await basisOf(db, ctx.projectId), lines: lines.map((l) => ({ ...l, linked: linked.includes(l.id) })), time };
}

/** 0.144: Ausgabe aus Zeitkosten nach Aufgaben aufschlüsseln – Summe der Zeilen = Betrag; verborgene Aufgaben ohne Titel */
export async function expenseTimeBreakdown(ctx: BudgetCtx, expenseId: string): Promise<ExpenseTimeBreakdownDto> {
  requireBudget(ctx);
  const [e] = await db.select().from(budgetExpense).where(and(eq(budgetExpense.id, expenseId), eq(budgetExpense.projectId, ctx.projectId)));
  if (!e) throw notFound('Diese Ausgabe gibt es nicht (mehr).');
  const [l] = await db.select({ areaId: budgetLine.areaId }).from(budgetLine).where(eq(budgetLine.id, e.lineId));
  if (!l || !ctxSees(ctx, l.areaId)) throw notFound('Diese Ausgabe gibt es nicht (mehr).');
  const tl = schema.timeCostLine;
  const rows = await db
    .select({ taskId: tl.taskId, title: sql<string | null>`max(${tl.taskTitle})`, minutes: sql<number>`coalesce(sum(case when ${tl.reason} = 'removed' then 0 else ${tl.minutes} end), 0)::int`, cents: sql<number>`sum(${tl.cents})::int` })
    .from(tl)
    .where(and(eq(tl.projectId, ctx.projectId), eq(tl.expenseId, expenseId)))
    .groupBy(tl.taskId);
  const ids = rows.map((r) => r.taskId).filter((x): x is string => !!x);
  const tasks = new Map(ids.length ? (await db.select({ id: schema.task.id, title: schema.task.title, areaId: schema.task.areaId }).from(schema.task).where(inArray(schema.task.id, ids))).map((t) => [t.id, t]) : []);
  return {
    expenseId,
    amountCents: e.amountCents,
    rows: rows
      .map((r) => {
        const t = r.taskId ? tasks.get(r.taskId) : undefined;
        const hidden = !!r.taskId && (!t || !seesTask(ctx.access, t));
        return { taskId: hidden ? null : r.taskId, title: hidden ? null : (t?.title ?? r.title), hidden, minutes: r.minutes, cents: r.cents };
      })
      .sort((a, b) => Number(!a.taskId) - Number(!b.taskId) || b.cents - a.cents),
  };
}

/**
 * ADR 0139: Anteil einer Position für eine Aufgabe setzen oder entfernen. Verknüpft Position und Aufgabe, falls nötig.
 * Nur Aufteilung (keine Kosten); mehr als der Plan ist erlaubt, wird aber angezeigt.
 */
export async function setAllocation(ctx: BudgetCtx, lineId: string, taskId: string, input: { opId: string; cents: number | null; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<BudgetLineDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'budget.allocation', request: { lineId, taskId, ...request } }, 200, async (tx) => {
    requireBudget(ctx);
    const l = await lockLine(tx, ctx, lineId);
    await requireTask(tx, ctx, taskId);
    const a = schema.budgetAllocation;
    if (input.cents === null) await tx.delete(a).where(and(eq(a.lineId, lineId), eq(a.taskId, taskId)));
    else {
      await tx
        .insert(a)
        .values({ projectId: ctx.projectId, lineId, taskId, cents: input.cents, note: input.note?.trim() || null, updatedBy: ctx.actor.id })
        .onConflictDoUpdate({ target: [a.lineId, a.taskId], set: { cents: input.cents, note: input.note?.trim() || null, updatedBy: ctx.actor.id, updatedAt: new Date() } });
      await addLinkTx(tx, ctx, opId, { kind: 'budget', id: lineId }, { kind: 'task', id: taskId }, [l.areaId, await taskArea(tx, taskId)]);
    }
    await emitBudget(tx, ctx, opId, l);
    return oneLine(tx, ctx, lineId);
  });
}

/**
 * ADR 0140: Ausgabe aus einer Kostenübernahme (Arbeitszeit) innerhalb der laufenden Operation der Zeitübernahme. Die
 * Position muss im Projekt sichtbar sein; ein Ereignis informiert Budget-Ansichten.
 */
export async function addTimeCostExpense(tx: Tx, ctx: BudgetCtx, opId: string, lineId: string, e: { id: string; title: string; amountCents: number; date: string }) {
  requireBudget(ctx);
  const l = await lockLine(tx, ctx, lineId);
  await tx.insert(budgetExpense).values({ id: e.id, projectId: ctx.projectId, lineId, commitmentId: null, title: e.title, amountCents: e.amountCents, date: e.date, receiptFileId: null, taskId: null, origin: 'time', createdBy: ctx.actor.id });
  await emitBudget(tx, ctx, opId, l, 'budget-expense', e.title, formatCents(e.amountCents));
}
