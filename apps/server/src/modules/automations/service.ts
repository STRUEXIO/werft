import { nextTimedTask } from './timed.js';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { addDays, todayIn } from '@werft/domain';
import { recipeParams, RECIPE_TRIGGER, triggerOf, type AutomationPreviewDto, type AutomationRuleDto, type AutomationRunDto, type ManualRuleDto, type RecipeKey } from '@werft/contracts';
import { config } from '../../app/config.js';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { seesIntake, seesTask, type Access } from '../access/service.js';
import { getProject, projectSettings } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { execute, preview, remindersFor } from './engine.js';
import type { Signal } from './signal.js';

/**
 * Manage rules (G02, ADR 0066): only the project manager; the rule acts on behalf of the manager who last saved
 * it. buttons (A03/A07) press everyone who is allowed to edit - executed with the rights of the owner,
 * additionally checked whether the person pressing the object sees.
 */

type Ctx = ProjectCtx & { role: string; access: Access };
const { automationRule, automationRun } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

function runDto(r: typeof automationRun.$inferSelect): AutomationRunDto {
  return {
    id: r.id,
    ruleId: r.ruleId,
    ruleVersion: r.ruleVersion,
    state: r.state === 'running' ? 'skipped' : r.state,
    reason: r.state === 'running' ? 'Läuft gerade …' : r.reason,
    target: r.targetKind ? { kind: r.targetKind, id: r.targetId ?? '', title: r.targetTitle } : null,
    effects: r.effects,
    ...(r.missingAssignment && { assignment: { intended: r.missingAssignment.userId, repaired: !!r.missingAssignment.repairedBy, replacement: r.missingAssignment.replacement } }),
    createdAt: r.createdAt.toISOString(),
    ...(r.scheduledAt && r.scheduleZone ? { schedule: { at: r.scheduledAt.toISOString(), zone: r.scheduleZone, finishedAt: r.finishedAt?.toISOString() ?? null } } : {}),
  };
}

async function ruleDto(r: typeof automationRule.$inferSelect): Promise<AutomationRuleDto> {
  const [last] = await db.select().from(automationRun).where(eq(automationRun.ruleId, r.id)).orderBy(desc(automationRun.createdAt)).limit(1);
  return { id: r.id, projectId: r.projectId, recipe: r.recipe as RecipeKey, trigger: r.trigger as AutomationRuleDto['trigger'], name: r.name, params: r.params, state: r.state, ownerId: r.ownerId, problem: r.problem, version: r.version, updatedAt: r.updatedAt.toISOString(), lastRun: last ? runDto(last) : null };
}

export async function listRules(projectId: string): Promise<AutomationRuleDto[]> {
  const rows = await db.select().from(automationRule).where(eq(automationRule.projectId, projectId)).orderBy(asc(automationRule.createdAt));
  return Promise.all(rows.map(ruleDto));
}

export async function runs(ruleId: string): Promise<AutomationRunDto[]> {
  const rule = eq(automationRun.ruleId, ruleId);
  const recent = await db.select().from(automationRun).where(rule).orderBy(desc(automationRun.createdAt)).limit(30);
  if (recent.length < 30) return recent.map(runDto);
  // A busy rule must not hide a missed assignment as soon as the next runs arrive.
  const pending = await db.select().from(automationRun).where(and(rule, isNotNull(automationRun.missingAssignment),
    sql`${automationRun.missingAssignment}->>'repairedBy' IS NULL`)).orderBy(asc(automationRun.createdAt)).limit(100);
  const seen = new Set(recent.map(r => r.id));
  return [...recent, ...pending.filter(r => !seen.has(r.id))].map(runDto);
}

function parseParams(recipe: RecipeKey, params: unknown) {
  const r = recipeParams[recipe].safeParse(params);
  if (!r.success) throw unprocessable('Die Einstellungen der Regel sind nicht vollständig.', Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'params', [i.message]])));
  return r.data as Record<string, unknown>;
}

/** Template projects: Rules remain drafts (paused) – active only in the project created from them */
async function assertActivatable(projectId: string, state: string) {
  if (state !== 'active') return;
  const p = await getProject(db, projectId);
  if (p && projectSettings(p).template) throw unprocessable('In einer Vorlage bleiben Regeln pausiert – im daraus angelegten Projekt einschalten.');
}

const emitRule = (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], ctx: Ctx, opId: string, id: string) =>
  emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'automation.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { id } });

export async function createRule(ctx: Ctx, input: { opId: string; id: string; recipe: RecipeKey; name: string; params: Record<string, unknown>; state: 'active' | 'paused' }) {
  const params = parseParams(input.recipe, input.params);
  await assertActivatable(ctx.projectId, input.state);
  const { opId, ...request } = input;
  return runOperation<AutomationRuleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    if ((await tx.select({ id: automationRule.id }).from(automationRule).where(eq(automationRule.id, input.id))).length) throw idTaken();
    const [row] = await tx
      .insert(automationRule)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, recipe: input.recipe, trigger: triggerOf(input.recipe, params), name: input.name, params, state: input.state, ownerId: ctx.actor.id })
      .returning();
    await emitRule(tx, ctx, opId, input.id);
    return { ...(await ruleDtoTx(row!)) };
  });
}

const ruleDtoTx = async (r: typeof automationRule.$inferSelect) => ({ ...(await ruleDto(r)) });

/** Change (new version – previous runs remain assigned to their version); saving makes the person the owner */
export async function updateRule(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; params?: Record<string, unknown>; state?: 'active' | 'paused' } }) {
  const { opId, ...request } = input;
  return runOperation<AutomationRuleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.update', request: { id, ...request } }, 200, async (tx) => {
    const [r] = await tx.select().from(automationRule).where(and(eq(automationRule.id, id), eq(automationRule.projectId, ctx.projectId))).for('update');
    if (!r) throw notFound('Diese Regel gibt es nicht mehr.');
    if (r.version !== input.expectedVersion) throw versionConflict(await ruleDto(r));
    const params = input.patch.params !== undefined ? parseParams(r.recipe as RecipeKey, input.patch.params) : r.params;
    const state = input.patch.state ?? (r.state === 'error' ? 'paused' : r.state);
    await assertActivatable(ctx.projectId, state);
    const [u] = await tx
      .update(automationRule)
      .set({ name: input.patch.name ?? r.name, params, trigger: triggerOf(r.recipe as RecipeKey, params), state, problem: null, ownerId: ctx.actor.id, version: r.version + 1, updatedAt: new Date() })
      .where(eq(automationRule.id, id))
      .returning();
    await emitRule(tx, ctx, opId, id);
    return ruleDto(u!);
  });
}

export async function removeRule(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'automation.remove', request: { id } }, 200, async (tx) => {
    const [r] = await tx.select({ id: automationRule.id }).from(automationRule).where(and(eq(automationRule.id, id), eq(automationRule.projectId, ctx.projectId)));
    if (!r) return { removed: true as const };
    await tx.delete(automationRule).where(eq(automationRule.id, id));
    await emitRule(tx, ctx, opId, id);
    return { removed: true as const };
  });
}

/** Buttons this person sees: active rules with manual shutter (with “Edit” only) */
export async function manualRules(ctx: Ctx): Promise<ManualRuleDto[]> {
  if (ctx.role === 'guest' || !seesIntake(ctx.access)) return [];
  const rows = await db
    .select()
    .from(automationRule)
    .where(and(eq(automationRule.projectId, ctx.projectId), eq(automationRule.state, 'active'), inArray(automationRule.trigger, ['manual.project', 'manual.task'])))
    .orderBy(asc(automationRule.createdAt));
  return rows.map((r) => ({ id: r.id, label: String(r.params.label ?? r.name), trigger: r.trigger as ManualRuleDto['trigger'] }));
}

/** Press the button: opId = occasion (double click affects once); result immediately back (also "it is still missing...") */
export async function runManual(ctx: Ctx, ruleId: string, input: { opId: string; taskId?: string }): Promise<AutomationRunDto> {
  if (ctx.role === 'guest' || !seesIntake(ctx.access)) throw forbidden('Dafür brauchst du „Bearbeiten“ in diesem Projekt.');
  const [r] = await db.select().from(automationRule).where(and(eq(automationRule.id, ruleId), eq(automationRule.projectId, ctx.projectId)));
  if (!r || !r.trigger.startsWith('manual.')) throw notFound();
  if (r.state !== 'active') throw unprocessable(r.state === 'error' ? `Die Regel ist gestört: ${r.problem ?? ''}` : 'Die Regel ist pausiert.');
  let target: Signal['target'] = { kind: 'project', id: ctx.projectId };
  if (r.trigger === 'manual.task') {
    if (!input.taskId) throw unprocessable('Für diesen Knopf braucht es eine Aufgabe.');
    const [t] = await db.select({ id: schema.task.id, areaId: schema.task.areaId }).from(schema.task).where(and(eq(schema.task.id, input.taskId), eq(schema.task.projectId, ctx.projectId)));
    if (!t || !seesTask(ctx.access, t)) throw notFound();
    target = { kind: 'task', id: t.id };
  }
  const s: Signal = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: r.trigger as Signal['trigger'], target, key: `${ctx.actor.id}:${input.opId}`, actorId: ctx.actor.id, day: todayIn(config.timeZone) };
  await execute(r, s, 0, []);
  const [run] = await db.select().from(automationRun).where(eq(automationRun.runKey, `${r.id}:${r.version}:${s.key}`));
  return runDto(run!);
}

/** Trying a failed run again – already successful steps do not work twice (same opIds) */
export async function retry(ctx: Ctx, runId: string): Promise<AutomationRunDto> {
  const [run] = await db.select().from(automationRun).where(and(eq(automationRun.id, runId), eq(automationRun.projectId, ctx.projectId)));
  if (!run) throw notFound();
  if (run.missingAssignment || run.state !== 'failed') throw unprocessable('Nur fehlgeschlagene Läufe lassen sich wiederholen.');
  const [r] = await db.select().from(automationRule).where(eq(automationRule.id, run.ruleId));
  if (!r || r.version !== run.ruleVersion) throw unprocessable('Die Regel wurde inzwischen geändert – der alte Lauf wird nicht wiederholt.');
  const [, , ...rest] = run.runKey.split(':');
  const s: Signal = { workspaceId: r.workspaceId, projectId: r.projectId, trigger: r.trigger as Signal['trigger'], target: { kind: (run.targetKind ?? 'project') as Signal['target']['kind'], id: run.targetId ?? r.projectId }, key: rest.join(':'), actorId: ctx.actor.id, day: todayIn(config.timeZone) };
  if (run.scheduledAt && run.scheduleZone) s.schedule = { at: run.scheduledAt.toISOString(), zone: run.scheduleZone };
  await execute(r, s, run.depth, [], { force: true });
  const [after] = await db.select().from(automationRun).where(eq(automationRun.id, runId));
  return runDto(after!);
}

/**
 * Without an explicit example, Werft takes the most recent suitable (latest operation, latest version,
 * completed milestone...).
 */
export async function previewRule(ctx: Ctx, input: { approvalFollowUp?: boolean; recipe: RecipeKey; params: Record<string, unknown>; target?: { kind: string; id: string } }): Promise<AutomationPreviewDto> {
  const trigger = triggerOf(input.recipe, input.params);
  let detail: string | undefined;
  const day = todayIn(config.timeZone);
  const base = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger, actorId: ctx.actor.id, day };
  let target: Signal['target'] | null = input.target ? (input.target as Signal['target']) : null;
  let key = target?.id ?? 'preview';
  const s = schema;
  const parsed = trigger === 'time.taskDue' && recipeParams.A14.safeParse(input.params);
  if (parsed && parsed.success && parsed.data.when.kind === 'dueReached' && parsed.data.when.offsetMinutes !== undefined) {
    const row = await nextTimedTask(ctx.projectId, ctx.access, parsed.data.when.offsetMinutes, parsed.data.if, target?.id);
    if (!row) return { wouldRun: false, reason: 'Noch kein passendes Beispiel im Projekt – die Regel lässt sich trotzdem einrichten.', effects: [], target: null };
    const schedule = { at: new Date(row.at).toISOString(), zone: config.timeZone };
    const result = await preview(ctx, input.recipe, input.params, { ...base, key, schedule, target: { kind: 'task', id: row.id } });
    return { ...result, schedule };
  }
  const created = trigger === 'task.created';
  if (created && input.approvalFollowUp) {
    const [example] = await db.select({ id: s.task.id }).from(s.task)
      .innerJoin(s.approvalRun, eq(s.approvalRun.followTaskId, s.task.id))
      .where(and(eq(s.task.projectId, ctx.projectId), eq(s.approvalRun.projectId, ctx.projectId), sql`${s.task.archivedAt} is null`))
      .orderBy(desc(s.task.createdAt), desc(s.task.id)).limit(1);
    if (!example) return { wouldRun: false, reason: 'Keine Folgeaufgabe aus einer Freigabe vorhanden.', effects: [], target: null };
    target = { kind: 'task', id: example.id };
  }
  if (!target) {
    if (trigger === 'intake.received') {
      // A09: most recent submission of the selected form
      const formId = input.recipe === 'A09' ? ((input.params as { formId?: string }).formId ?? null) : null;
      const [x] = await db
        .select({ id: s.intakeItem.id })
        .from(s.intakeItem)
        .where(and(eq(s.intakeItem.projectId, ctx.projectId), formId ? eq(s.intakeItem.formId, formId) : sql`true`))
        .orderBy(desc(s.intakeItem.receivedAt))
        .limit(1);
      if (x) target = { kind: 'intake', id: x.id };
    } else if (trigger === 'budget.commitment') {
      const [x] = await db.select({ id: s.budgetCommitment.id, v: s.budgetCommitment.version }).from(s.budgetCommitment).where(eq(s.budgetCommitment.projectId, ctx.projectId)).orderBy(desc(s.budgetCommitment.updatedAt)).limit(1);
      if (x) (target = { kind: 'commitment', id: x.id }), (key = `${x.id}:${x.v}`);
    } else if (trigger === 'file.version') {
      const [x] = await db.select({ id: s.fileVersion.fileId, v: s.fileVersion.id }).from(s.fileVersion).where(eq(s.fileVersion.projectId, ctx.projectId)).orderBy(desc(s.fileVersion.createdAt)).limit(1);
      if (x) (target = { kind: 'file', id: x.id }), (key = x.v);
    } else if (trigger === 'approval.changes') {
      const [x] = await db.select({ id: s.approval.id }).from(s.approval).where(and(eq(s.approval.projectId, ctx.projectId), eq(s.approval.state, 'changes'))).orderBy(desc(s.approval.decidedAt)).limit(1);
      if (x) target = { kind: 'approval', id: x.id };
    } else if (trigger === 'task.milestoneDone') {
      const [x] = await db.select({ id: s.task.id }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId), eq(s.task.milestone, true), isNotNull(s.task.completedAt))).orderBy(desc(s.task.completedAt)).limit(1);
      if (x) target = { kind: 'task', id: x.id };
    } else if (trigger === 'task.unblocked') {
      const [x] = await db.execute<{ id: string }>(sql`select t.id from ${s.task} t where t.project_id = ${ctx.projectId} and t.completed_at is null and t.archived_at is null and exists (select 1 from ${s.taskDependency} d where d.task_id = t.id) order by t.updated_at desc limit 1`);
      if (x) target = { kind: 'task', id: x.id };
    } else if (trigger === 'manual.task') {
      const [x] = await db.select({ id: s.task.id }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId), sql`${s.task.completedAt} is null and ${s.task.archivedAt} is null`)).orderBy(desc(s.task.updatedAt)).limit(1);
      if (x) target = { kind: 'task', id: x.id };
    } else if (trigger === 'task.status') {
      // ADR 0127: most recent task in the chosen column
      const statusId = (input.params as { when?: { statusId?: string } }).when?.statusId;
      const [x] = statusId ? await db.select({ id: s.task.id }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId), eq(s.task.statusId, statusId), sql`${s.task.archivedAt} is null`)).orderBy(desc(s.task.updatedAt)).limit(1) : [];
      if (x) target = { kind: 'task', id: x.id };
    } else if (trigger === 'task.completed' || trigger === 'task.reopened') {
      const listId = (input.params as { if?: { listId?: string } }).if?.listId;
      const [x] = await db.select({ id: s.task.id }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId),
        sql`${s.task.archivedAt} is null`, trigger === 'task.completed' ? sql`${s.task.completedAt} is not null` : sql`${s.task.completedAt} is null`, listId ? eq(s.task.listId, listId) : undefined)).orderBy(desc(s.task.updatedAt)).limit(1);
      if (x) target = { kind: 'task', id: x.id };
    } else if (trigger === 'task.assigned') {
      // ADR 0127: most recent assignment (to the chosen person)
      const userId = (input.params as { when?: { userId?: string | null } }).when?.userId ?? null;
      const [x] = await db
        .select({ id: s.taskAssignee.taskId, userId: s.taskAssignee.userId })
        .from(s.taskAssignee)
        .innerJoin(s.task, eq(s.task.id, s.taskAssignee.taskId))
        .where(and(eq(s.taskAssignee.projectId, ctx.projectId), userId ? eq(s.taskAssignee.userId, userId) : sql`true`, sql`${s.task.archivedAt} is null`))
        .orderBy(desc(s.taskAssignee.createdAt))
        .limit(1);
      if (x) (target = { kind: 'task', id: x.id }), (detail = x.userId);
    } else if (trigger === 'task.created' || trigger === 'task.statusLeft' || trigger === 'task.labeled' || trigger === 'task.unlabeled' || trigger === 'task.dueChanged' || trigger === 'task.checklistDone' || trigger === 'task.fieldChanged' || trigger === 'time.taskDue') {
      // ADR 0377: Example = the most recent suitable task; the detail of the occasion as the rule expects it
      const when = ((input.params as { when?: Record<string, unknown> }).when ?? {}) as { from?: string[]; statusId?: string; labelId?: string | null; change?: string; fieldId?: string; offsetDays?: number };
      const due = trigger === 'time.taskDue' ? addDays(day, -(when.offsetDays ?? 0)) : null;
      const [x] = await db
        .select({ id: s.task.id })
        .from(s.task)
        .where(and(eq(s.task.projectId, ctx.projectId), sql`${s.task.archivedAt} is null`, trigger === 'task.created' ? undefined : sql`${s.task.completedAt} is null`, due ? eq(s.task.dueDate, due) : undefined))
        .orderBy(desc(trigger === 'task.created' ? s.task.createdAt : s.task.updatedAt))
        .limit(1);
      if (x) target = { kind: 'task', id: x.id };
      detail = trigger === 'task.created' ? (when.from?.[0] ?? 'manual') : trigger === 'task.statusLeft' ? when.statusId : trigger === 'task.labeled' || trigger === 'task.unlabeled' ? (when.labelId ?? undefined) : trigger === 'task.dueChanged' ? (when.change && when.change !== 'any' ? when.change : 'set') : trigger === 'task.fieldChanged' ? when.fieldId : undefined;
    } else if (trigger === 'manual.project') target = { kind: 'project', id: ctx.projectId };
    else if (input.recipe === 'A02' || input.recipe === 'A12' || input.recipe === 'A13') {
      // Preview = what today’s matching would do (without title – the preview may see more people than content)
      const r = await remindersFor(ctx.projectId, input.recipe, input.params, day);
      return r.length
        ? { wouldRun: true, reason: 'Würde heute ausgeführt.', effects: r.slice(0, 10).map((x) => x.text).concat(r.length > 10 ? [`… und ${r.length - 10} weitere`] : []), target: null }
        : { wouldRun: false, reason: input.recipe === 'A02' ? 'Heute wartet kein Vorgang so lange.' : input.recipe === 'A12' ? 'Heute wartet kein Vorgang so lange auf eine Antwort von außen.' : 'Heute ist keine Frist überschritten.', effects: [], target: null };
    } else if (trigger === 'time.anchor') return { wouldRun: false, reason: 'Zeitregeln prüft Werft täglich; die Vorschau zeigt sie nach dem ersten Stichtag im Protokoll.', effects: [], target: null };
  }
  if (!target) return { wouldRun: false, reason: 'Noch kein passendes Beispiel im Projekt – die Regel lässt sich trotzdem einrichten.', effects: [], target: null };
  if (target.kind === 'task') {
    const [t] = await db.select({ id: s.task.id, areaId: s.task.areaId }).from(s.task).where(and(eq(s.task.id, target.id), eq(s.task.projectId, ctx.projectId)));
    if (!t || !seesTask(ctx.access, t)) throw notFound();
  }
  if (created && target.kind === 'task') {
    const [followUp] = await db.select({ id: s.approvalRun.id }).from(s.approvalRun)
      .where(and(eq(s.approvalRun.projectId, ctx.projectId), eq(s.approvalRun.followTaskId, target.id))).limit(1);
    if (followUp) {
      const result = await preview(ctx, input.recipe, input.params, { ...base, target, key, detail: 'content' });
      return { ...result, approvalFollowUp: true };
    }
  }
  return preview(ctx, input.recipe, input.params, { ...base, target, key, ...(detail ? { detail } : {}) });
}

export { recipeParams };
