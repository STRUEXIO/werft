import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { ApprovalKind, ApprovalRunDto, RunStepMode, RunStepState } from '@werft/contracts';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaOf, type Access } from '../access/service.js';
import { snapshotVersion } from '../docs/service.js';
import { addLinkTx } from '../links/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import { reviewerAccess, approverProblem, emitApproval, refsFor, sees, target, toDtos } from './service.js';

/**
 * approval process (G10), ADR 0086: A approval run has orderly steps on one fixed version; each stage consists
 * of explicit approvals (existing model) and sets “all” or “one person is sufficient”. The next stage does not
 * start until the current one has been accepted – idempotent under lock of the approval run. “Changes” stop the
 * approval run; a new version needs a new approval run. Authorisations are re-checked before each new request.
 * Automations never agree (they do not decide approvals).
 */
const { approval, approvalRun, task } = schema;
type Run = typeof approvalRun.$inferSelect;
type Step = Run['steps'][number];
type RunCtx = ProjectCtx & { role: string };
type Action = 'run-started' | 'run-step' | 'run-approved' | 'run-stopped' | 'run-withdrawn' | 'approval-substituted';
const refOf = (r: Pick<Run, 'targetKind' | 'targetId'>) => ({ kind: r.targetKind as ApprovalKind, id: r.targetId });

// Evaluate current access, not just the presence of a pending database row.
async function runsDto(q: Tx | typeof db, rows: Run[], leaving?: string): Promise<ApprovalRunDto[]> {
  if (!rows.length) return [];
  const apps = await q.select().from(approval).where(inArray(approval.runId, rows.map((r) => r.id))).orderBy(asc(approval.createdAt));
  const dtos = await toDtos(q, apps);
  const out: ApprovalRunDto[] = [];
  const access = new Map<string, Access | null>();
  async function currentAccess(projectId: string, userId: string | null) {
    if (!userId || userId === leaving) return null;
    const key = projectId + ':' + userId;
    if (!access.has(key)) {
      access.set(key, await reviewerAccess(q, projectId, userId));
    }
    return access.get(key);
  }
  for (const r of rows) {
    const cur = await target(q, r.projectId, refOf(r));
    const mine = dtos.filter((a) => a.runId === r.id);
    const steps = r.steps.map((s, index) => ({ index, name: s.name, mode: s.mode as RunStepMode, state: s.state as RunStepState, approvals: mine.filter((a) => a.stepIndex === index) }));
    const active = steps[r.currentStep];
    let blocked = false;
    let restartRequired = false;
    if (r.state === 'running' && active) {
      const pending = active.approvals.filter(a => a.state === 'pending');
      let available = 0;
      for (const a of pending) {
        const rights = await currentAccess(r.projectId, a.approverId);
        if (cur && rights && sees(rights, refOf(r), cur.areaId)) available++;
      }
      const approvalsGiven = active.approvals.filter(a => a.state === 'approved').length;
      const required = active.mode === 'all' ? r.steps[r.currentStep]!.approverIds.length : 1;
      blocked = !available || approvalsGiven + available < required;
      restartRequired = !pending.length || approvalsGiven + pending.length < required;
    }
    out.push({
      id: r.id,
      projectId: r.projectId,
      kind: r.targetKind,
      targetId: r.targetId,
      title: r.title,
      versionId: r.versionId,
      versionNumber: r.versionNumber,
      state: r.state,
      currentStep: r.currentStep,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      followUp: r.followUp,
      followTaskId: r.followTaskId,
      changedSince: !!cur && r.targetKind !== 'task' && cur.versionId !== r.versionId,
      blocked,
      restartRequired,
      steps,
    });
  }
  return out;
}

export async function removalApprovals(projectId: string, leaving: string, access: Access) {
  const requests = await db.select().from(approval).where(and(eq(approval.projectId, projectId),
    eq(approval.approverId, leaving), eq(approval.state, 'pending')));
  const ids = requests.flatMap(a => a.runId ? [a.runId] : []);
  const runs = ids.length ? await db.select().from(approvalRun)
    .where(and(eq(approvalRun.projectId, projectId), inArray(approvalRun.id, ids))) : [];
  const blocked = new Set((await runsDto(db, runs, leaving)).filter(r => r.blocked).map(r => r.id));
  const visible = [];
  for (const a of requests) {
    const at = await areaOf(db, a.targetKind, a.targetId);
    if (at?.projectId === projectId && sees(access, refOf(a), at.areaId)) {
      visible.push({ id: a.id, title: a.title, runId: a.runId, blockedAfterRemoval: !a.runId || blocked.has(a.runId) });
    }
  }
  return visible;
}

async function emitRun(tx: Tx, ctx: ProjectCtx, opId: string, run: Run, action: Action, excerpt?: string) {
  const at = await areaOf(tx, run.targetKind, run.targetId);
  await emitEvent(tx, {
    scope: { type: 'project', id: ctx.projectId },
    workspaceId: ctx.workspaceId,
    type: 'approval.run.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: run.id,
    payload: { runId: run.id, targetId: run.targetId },
    meta: { action, name: run.title, ...(run.targetKind === 'task' ? { taskId: run.targetId, title: run.title } : {}), ...(excerpt ? { excerpt } : {}) },
    area: at?.areaId ?? null,
    task: run.targetKind === 'task' ? run.targetId : null,
  });
  await touchActivity(tx, ctx.projectId);
}

/** Keep unfilled seats substitutable without addressing a request to an ineligible account. */
async function activateStep(tx: Tx, ctx: ProjectCtx, opId: string, run: Run, index: number) {
  const ref = refOf(run);
  const cur = await target(tx, run.projectId, ref);
  if (!cur) return 0;
  const by = { projectId: run.projectId, actor: { id: run.createdBy ?? '' } };
  let n = 0;
  for (const userId of run.steps[index]!.approverIds) {
    const unavailable = await approverProblem(tx, by, userId, ref, cur.areaId);
    const [row] = await tx
      .insert(approval)
      .values({
        id: crypto.randomUUID(),
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        targetKind: run.targetKind,
        targetId: run.targetId,
        title: run.title,
        versionId: run.versionId,
        versionNumber: run.versionNumber,
        requestedBy: run.createdBy,
        approverId: unavailable ? null : userId,
        message: run.message,
        dueDate: run.dueDate,
        runId: run.id,
        stepIndex: index,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) continue;
    if (unavailable) continue;
    n++;
    await notify(tx, { workspaceId: run.workspaceId, projectId: run.projectId, ...refsFor(row), kind: 'approval', actorId: run.createdBy, title: run.title, excerpt: run.steps[index]!.name, userIds: [userId] });
    await emitApproval(tx, ctx, opId, row, cur.areaId, 'approval-requested');
  }
  return n;
}

async function lockRun(tx: Tx, projectId: string, id: string) {
  const [r] = await tx.select().from(approvalRun).where(and(eq(approvalRun.id, id), eq(approvalRun.projectId, projectId))).for('update');
  if (!r) throw notFound('Dieses Freigabeverfahren gibt es nicht.');
  return r;
}

/** withdraw open approvals of the run (optional only one stage) – with explanation in the comment */
async function withdrawPending(tx: Tx, ctx: ProjectCtx, opId: string, run: Run, comment: string, stepIndex?: number) {
  const rows = await tx
    .update(approval)
    .set({ state: 'withdrawn', decidedAt: new Date(), comment })
    .where(and(eq(approval.runId, run.id), eq(approval.state, 'pending'), stepIndex !== undefined ? eq(approval.stepIndex, stepIndex) : undefined))
    .returning();
  const at = rows.length ? await areaOf(tx, run.targetKind, run.targetId) : null;
  for (const r of rows) await emitApproval(tx, ctx, opId, r, at?.areaId ?? null, 'approval-withdrawn');
}

/**
 * After each individual decision (in the same transaction as `decide`): evaluate stage, create the next stage,
 * if necessary, or complete the run.
 */
export async function advanceRun(tx: Tx, ctx: ProjectCtx, opId: string, runId: string) {
  const run = await lockRun(tx, ctx.projectId, runId);
  if (run.state !== 'running') return;
  const idx = run.currentStep;
  const step = run.steps[idx]!;
  if (step.state !== 'active') return;
  const rows = await tx.select({ state: approval.state }).from(approval).where(and(eq(approval.runId, run.id), eq(approval.stepIndex, idx)));
  const steps: Step[] = run.steps.map((s) => ({ ...s }));
  if (rows.some((r) => r.state === 'changes')) {
    // Requesting changes: Run stops, remaining requests are withdrawn; rework is a new run
    steps[idx]!.state = 'changes';
    for (let i = idx + 1; i < steps.length; i++) steps[i]!.state = 'stopped';
    const [u] = await tx.update(approvalRun).set({ state: 'changes', steps, finishedAt: new Date() }).where(eq(approvalRun.id, run.id)).returning();
    await withdrawPending(tx, ctx, opId, u!, 'Freigabeverfahren gestoppt – Änderungen erbeten');
    await emitRun(tx, ctx, opId, u!, 'run-stopped', step.name);
    return;
  }
  const approved = rows.filter((r) => r.state === 'approved').length;
  const pending = rows.filter((r) => r.state === 'pending').length;
  const done = step.mode === 'any' ? approved >= 1 : approved >= step.approverIds.length && pending === 0;
  if (!done) return;
  if (step.mode === 'any' && pending) await withdrawPending(tx, ctx, opId, run, 'Nicht mehr nötig – eine Abnahme genügt in dieser Stufe', idx);
  steps[idx]!.state = 'approved';
  if (idx === steps.length - 1) {
    let followTaskId: string | null = null;
    if (run.followUp && !run.followTaskId) {
      // Follow-up work only now – as a task with origin of the accepted content
      // ADR 0112: Follow-up work in the area of the accepted content – if there is a list, it arises (no one is asked)
      const at = await areaOf(tx, run.targetKind, run.targetId);
      const t = await insertTask(tx, { ...ctx, actor: { ...ctx.actor, id: run.createdBy ?? ctx.actor.id } } as ProjectCtx, opId, { origin: 'content', title: run.followUp }, { areaId: at?.areaId ?? null, createList: true });
      followTaskId = t.id;
      const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
      if (!(run.targetKind === 'task' && run.targetId === t.id)) await addLinkTx(tx, ctx, opId, refOf(run), { kind: 'task', id: t.id }, [at?.areaId ?? null, ta?.areaId ?? null], true);
    }
    const [u] = await tx.update(approvalRun).set({ state: 'approved', steps, finishedAt: new Date(), ...(followTaskId ? { followTaskId } : {}) }).where(eq(approvalRun.id, run.id)).returning();
    if (run.createdBy) await notify(tx, { workspaceId: run.workspaceId, projectId: run.projectId, ...refsFor(run), kind: 'approved', actorId: ctx.actor.id, title: run.title, excerpt: 'Freigabeverfahren abgeschlossen', userIds: [run.createdBy] });
    await emitRun(tx, ctx, opId, u!, 'run-approved');
    return;
  }
  steps[idx + 1]!.state = 'active';
  const [u] = await tx.update(approvalRun).set({ steps, currentStep: idx + 1 }).where(eq(approvalRun.id, run.id)).returning();
  await activateStep(tx, ctx, opId, u!, idx + 1);
  await emitRun(tx, ctx, opId, u!, 'run-step', steps[idx + 1]!.name);
}

export async function startRun(
  ctx: RunCtx,
  input: { opId: string; id: string; kind: ApprovalKind; targetId: string; steps: { name: string; mode: RunStepMode; approverIds: string[] }[]; message?: string; dueDate?: string | null; followUp?: string },
) {
  const { opId, ...request } = input;
  return runOperation<ApprovalRunDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.run.start', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    if (ctx.role === 'guest') throw forbidden();
    const ref = { kind: input.kind, id: input.targetId };
    const cur = await target(tx, ctx.projectId, ref);
    if (!cur || !sees(ctx.access as Access | undefined, ref, cur.areaId)) throw notFound('Diesen Inhalt gibt es nicht (mehr).');
    const [dup] = await tx.select({ id: approvalRun.id }).from(approvalRun).where(eq(approvalRun.id, input.id));
    if (dup) throw unprocessable('Diese ID ist schon vergeben.');
    const [running] = await tx.select({ id: approvalRun.id }).from(approvalRun).where(and(eq(approvalRun.targetId, input.targetId), eq(approvalRun.state, 'running')));
    if (running) throw unprocessable('Für diesen Inhalt läuft schon ein Freigabeverfahren.');
    for (const s of input.steps) {
      if (new Set(s.approverIds).size !== s.approverIds.length) throw unprocessable(`Stufe „${s.name}“: eine Person ist doppelt eingetragen.`);
      for (const uid of s.approverIds) {
        const problem = await approverProblem(tx, ctx, uid, ref, cur.areaId);
        if (problem) throw unprocessable(`Stufe „${s.name}“: ${problem}`);
      }
    }
    let versionId = cur.versionId;
    let versionNumber = cur.versionNumber;
    if (input.kind === 'page') {
      const v = await snapshotVersion(tx, ctx.projectId, input.targetId, ctx.actor.id, 'Zur Freigabe');
      versionId = v.id;
      versionNumber = v.number;
    }
    const steps: Step[] = input.steps.map((s, i) => ({ name: s.name, mode: s.mode, approverIds: s.approverIds, state: i === 0 ? 'active' : 'waiting' }));
    const [run] = await tx
      .insert(approvalRun)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, targetKind: input.kind, targetId: input.targetId, title: cur.title, versionId, versionNumber, steps, message: input.message || null, dueDate: input.dueDate ?? null, followUp: input.followUp?.trim() || null, createdBy: ctx.actor.id })
      .returning();
    await activateStep(tx, ctx, opId, run!, 0);
    await emitRun(tx, ctx, opId, run!, 'run-started', steps.map((s) => s.name).join(' → '));
    return (await runsDto(tx, [run!]))[0]!;
  });
}

export async function withdrawRun(ctx: RunCtx, id: string, opId: string) {
  return runOperation<ApprovalRunDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.run.withdraw', request: { id } }, 200, async (tx) => {
    const run = await lockRun(tx, ctx.projectId, id);
    if (run.createdBy !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Zurückziehen kann, wer das Verfahren gestartet hat, oder die Projektleitung.');
    if (run.state !== 'running') throw unprocessable('Dieses Freigabeverfahren ist schon abgeschlossen.');
    const steps: Step[] = run.steps.map((s) => ({ ...s, state: s.state === 'active' || s.state === 'waiting' ? 'stopped' : s.state }));
    const [u] = await tx.update(approvalRun).set({ state: 'withdrawn', steps, finishedAt: new Date() }).where(eq(approvalRun.id, id)).returning();
    await withdrawPending(tx, ctx, opId, u!, 'Freigabeverfahren zurückgezogen');
    await emitRun(tx, ctx, opId, u!, 'run-withdrawn');
    return (await runsDto(tx, [u!]))[0]!;
  });
}

/** Representation: authorized person (start or line) replaces an open request of the current level – with reason */
export async function substitute(ctx: RunCtx, id: string, input: { opId: string; approvalId: string; userId: string; reason: string }) {
  const { opId, ...request } = input;
  return runOperation<ApprovalRunDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'approval.run.substitute', request: { projectId: ctx.projectId, id, ...request } }, 200, async (tx) => {
    const run = await lockRun(tx, ctx.projectId, id);
    if (run.createdBy !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Eine Vertretung bestimmt, wer das Verfahren gestartet hat, oder die Projektleitung.');
    if (run.state !== 'running') throw unprocessable('Dieses Freigabeverfahren ist schon abgeschlossen.');
    const [old] = await tx.select().from(approval).where(and(eq(approval.id, input.approvalId), eq(approval.runId, id))).for('update');
    if (!old || old.stepIndex !== run.currentStep) throw unprocessable('Diese Anfrage gehört nicht zur aktuellen Stufe.');
    const steps: Step[] = run.steps.map((s) => ({ ...s, approverIds: [...s.approverIds] }));
    const step = steps[run.currentStep]!;
    if (step.approverIds.includes(input.userId) && input.userId !== old.approverId) throw unprocessable('Diese Person ist in der Stufe schon eingetragen.');
    const cur = await target(tx, ctx.projectId, refOf(run));
    if (!cur) throw unprocessable('Den Inhalt gibt es nicht mehr.');
    const actorAccess = await accessFor(tx, ctx.projectId, ctx.actor.id, ctx.role);
    if (!sees(actorAccess, refOf(run), cur.areaId)) throw notFound();
    const problem = await approverProblem(tx, { projectId: ctx.projectId, actor: { id: run.createdBy ?? '' } }, input.userId, refOf(run), cur.areaId);
    if (problem) throw unprocessable(problem);
    if (old.state !== 'pending') throw unprocessable('Diese Anfrage ist schon entschieden.');
    let previous = old.approverId;
    if (!previous) {
      const current = await tx.select({ id: approval.approverId, state: approval.state }).from(approval)
        .where(and(eq(approval.runId, id), eq(approval.stepIndex, run.currentStep)));
      const occupied = new Set(current.filter(a => a.state !== 'withdrawn').map(a => a.id));
      previous = step.approverIds.find(uid => !occupied.has(uid)) ?? null;
    }
    if (!previous || !step.approverIds.includes(previous)) throw notFound();
    const [w] = await tx.update(approval).set({ state: 'withdrawn', decidedAt: new Date(), comment: `Vertretung: ${input.reason}` }).where(eq(approval.id, old.id)).returning();
    await emitApproval(tx, ctx, opId, w!, cur.areaId, 'approval-withdrawn');
    step.approverIds = step.approverIds.map(x => x === previous ? input.userId : x);
    const [u] = await tx.update(approvalRun).set({ steps }).where(eq(approvalRun.id, id)).returning();
    // request this person in the current stage (no automatic identity replacement elsewhere)
    const only: Run = { ...u!, steps: u!.steps.map((s, i) => (i === run.currentStep ? { ...s, approverIds: [input.userId] } : s)) };
    await activateStep(tx, ctx, opId, only, run.currentStep);
    const names = await tx.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [old.approverId ?? '', input.userId]));
    const n = (x: string | null) => names.find((y) => y.id === x)?.name ?? '?';
    await emitRun(tx, ctx, opId, u!, 'approval-substituted', `${n(old.approverId)} → ${n(input.userId)}: ${input.reason}`);
    return (await runsDto(tx, [u!]))[0]!;
  });
}

// Call only after forTarget has verified visibility of the content.
export async function hasProcedure(projectId: string, kind: ApprovalKind, targetId: string) {
  const [hit] = await db.select({ id: approvalRun.id }).from(approvalRun).where(and(
    eq(approvalRun.projectId, projectId), eq(approvalRun.targetKind, kind),
    eq(approvalRun.targetId, targetId),
  )).limit(1);
  return !!hit;
}

/** Runs for visible content, newest first. */
export async function runsFor(projectId: string, ref: { kind: ApprovalKind; id: string }, access?: Access): Promise<ApprovalRunDto[] | null> {
  const at = await areaOf(db, ref.kind, ref.id);
  if (!at || at.projectId !== projectId || !sees(access, ref, at.areaId)) return null;
  const rows = await db.select().from(approvalRun).where(and(eq(approvalRun.projectId, projectId), eq(approvalRun.targetId, ref.id))).orderBy(desc(approvalRun.createdAt)).limit(20);
  return runsDto(db, rows);
}
