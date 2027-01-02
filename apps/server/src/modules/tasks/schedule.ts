import { schedulePressure } from '../capacity/service.js';
import { DEFAULT_HOLIDAY_REGION } from '@werft/domain';
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { forbidden, unprocessable, versionConflict } from '../../app/errors.js';
import { runOperation } from '../../platform/ops.js';
import { stageOf } from '../access/service.js';
import type { ProjectCtx } from './service.js';
import { writeScheduleDates } from './service.js';
import { criticalPath, planSchedule, scheduleConflicts, type ScheduledTask } from './schedulePlan.js';

const { task, taskDependency, operation } = schema;
type Q = Tx | typeof db;
const day = (value: string) => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86_400_000);
const proposalSignature = (stateSignature: string, input: { taskId: string; dueDate: string; startDate?: string }) => createHash('sha256').update(JSON.stringify([stateSignature, input.taskId, input.dueDate, input.startDate ?? null])).digest('hex');

function allowed(ctx: ProjectCtx) {
  if (!ctx.access?.full || ctx.access.preview || stageOf(ctx.access) !== 'edit') throw forbidden();
}

async function scheduleRegion(q: Q, ctx: ProjectCtx) {
  const [workspace] = await q.select({ settings: schema.workspace.settings }).from(schema.workspace)
    .where(eq(schema.workspace.id, ctx.workspaceId));
  return workspace?.settings?.holidays ?? DEFAULT_HOLIDAY_REGION;
}

async function spacing(q: Q, ctx: ProjectCtx, signature: string, workdays?: boolean) {
  if (!workdays) return { signature, region: undefined };
  const region = await scheduleRegion(q, ctx);
  return { signature: JSON.stringify([signature, 'workdays-v2', region]), region };
}

async function graph(q: Q, ctx: ProjectCtx) {
  const rows = await q.select({ id: task.id, title: task.title, dueDate: task.dueDate, startDate: task.startDate, dueTime: task.dueTime, completedAt: task.completedAt, milestone: task.milestone, eventBinding: task.eventBinding, anchorRule: task.anchorRule, repeat: task.repeat, version: task.version }).from(task).where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt))).orderBy(task.number);
  const edges = await q.select({ taskId: taskDependency.taskId, dependsOnId: taskDependency.dependsOnId }).from(taskDependency).where(eq(taskDependency.projectId, ctx.projectId)).orderBy(taskDependency.taskId, taskDependency.dependsOnId);
  const dependencies = new Map<string, string[]>();
  for (const edge of edges) dependencies.set(edge.taskId, [...(dependencies.get(edge.taskId) ?? []), edge.dependsOnId]);
  const tasks: ScheduledTask[] = rows.map(row => ({ id: row.id, title: row.title, startDate: row.startDate, dueDate: row.dueDate, dependsOn: dependencies.get(row.id) ?? [], fixed: !!(row.completedAt || row.milestone || row.dueTime || row.eventBinding || row.anchorRule || row.repeat) }));
  const signature = createHash('sha256').update(JSON.stringify({ rows: rows.map(row => [row.id, row.version, row.dueDate, row.startDate]).sort(), edges: edges.map(edge => [edge.taskId, edge.dependsOnId]).sort() })).digest('hex');
  return { rows, tasks, signature };
}

export async function critical(ctx: ProjectCtx, workdays = false) {
  allowed(ctx);
  if (ctx.access?.guest) throw forbidden();
  const state = await graph(db, ctx);
  const milestones = new Set(state.rows.filter(r => r.milestone).map(r => r.id));
  return { plan: criticalPath(state.tasks.map(t => ({ ...t, milestone: milestones.has(t.id) })), workdays ? await scheduleRegion(db, ctx) : undefined) };
}

export async function conflicts(ctx: ProjectCtx) {
  allowed(ctx);
  const state = await graph(db, ctx);
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  return { items: scheduleConflicts(state.tasks).map(item => ({ ...item, title: byId.get(item.taskId)?.title ?? '', predecessorTitle: byId.get(item.predecessorId)?.title ?? '' })) };
}

export async function preview(ctx: ProjectCtx, taskId: string, dueDate: string, startDate?: string, workdays?: boolean) {
  allowed(ctx);
  const state = await graph(db, ctx);
  const current = state.rows.find(row => row.id === taskId);
  if (!current) throw unprocessable('Die Aufgabe ist nicht verfügbar.');
  if ((startDate ?? current.startDate ?? '') > dueDate) throw unprocessable('Der Beginn liegt nach dem Fälligkeitstermin.');
  const calendar = await spacing(db, ctx, state.signature, workdays);
  const plan = planSchedule(state.tasks, { taskId, dueDate, startDate }, () => true, calendar.region);
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const invalidStarts = plan.moves.filter(move => (move.startTo ?? rows.get(move.taskId)?.startDate ?? '') > move.to).map(move => move.taskId);
  const planned = new Map(plan.moves.map(move => [move.taskId, move.to]));
  const slack = (item: ScheduledTask, dates: Map<string, string>, starts: Map<string, string>) => {
    const predecessors = item.dependsOn.map(id => dates.get(id)).filter((value): value is string => !!value);
    const own = starts.get(item.id) ?? dates.get(item.id);
    if (!own || !predecessors.length) return null;
    const latest = predecessors.reduce((a, b) => a > b ? a : b);
    return plan.axis ? plan.axis.start(own) - plan.axis.end(latest) - 1 : day(own) - day(latest) - 1;
  };
  const oldDates = new Map(state.tasks.flatMap(item => item.dueDate ? [[item.id, item.dueDate] as const] : []));
  const oldStarts = new Map(state.tasks.flatMap(item => item.startDate ? [[item.id, item.startDate] as const] : []));
  const newDates = new Map([...oldDates, ...planned]);
  const newStarts = new Map([...oldStarts, ...plan.moves.flatMap(move => move.startTo ? [[move.taskId, move.startTo] as const] : [])]);
  const impacts = plan.affectedTaskIds.map(id => {
    const item = byId.get(id)!;
    return { taskId: id, title: item.title, fixed: item.fixed, from: item.dueDate, to: newDates.get(id) ?? null, startFrom: item.startDate, startTo: newStarts.get(id) ?? null, bufferBefore: slack(item, oldDates, oldStarts), bufferAfter: slack(item, newDates, newStarts) };
  });
  const pressure = workdays && plan.affectedTaskIds.length > 1 ? await schedulePressure(ctx, plan.moves.map(m => ({
    taskId: m.taskId, start: newStarts.get(m.taskId) ?? null, due: m.to,
  }))) : undefined;
  return { pressure, dueDate, startDate, signature: proposalSignature(calendar.signature, { taskId, dueDate, startDate }), moves: plan.moves.map(move => ({ ...move, title: byId.get(move.taskId)?.title ?? '' })), impacts, conflicts: plan.conflicts.map(conflict => ({ ...conflict, title: byId.get(conflict.taskId)?.title ?? '', predecessorTitle: byId.get(conflict.predecessorId)?.title ?? '' })), unresolved: [...new Set([...plan.unresolved, ...invalidStarts])] };
}

export async function apply(ctx: ProjectCtx, input: { taskId: string; dueDate: string; startDate?: string; workdays?: boolean; signature: string; opId: string }) {
  allowed(ctx);
  return runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.schedule', request: input }, 200, async tx => {
    const state = await graph(tx, ctx);
    const calendar = await spacing(tx, ctx, state.signature, input.workdays);
    if (proposalSignature(calendar.signature, input) !== input.signature) throw versionConflict(null);
    const current = state.rows.find(row => row.id === input.taskId);
    if (!current || (input.startDate ?? current.startDate ?? '') > input.dueDate) throw unprocessable('Die Aufgabe ist nicht verfügbar oder ihr Beginn liegt nach dem Fälligkeitstermin.');
    const plan = planSchedule(state.tasks, { taskId: input.taskId, dueDate: input.dueDate, startDate: input.startDate }, () => true, calendar.region);
    if (plan.unresolved.length || plan.conflicts.length) throw unprocessable('Löse feste Termine und Konflikte vor der gemeinsamen Verschiebung.');
    const byId = new Map(state.rows.map(row => [row.id, row]));
    const changes: { taskId: string; from: string | null; to: string; startFrom?: string | null; startTo?: string; version: number }[] = [];
    for (const move of plan.moves) {
      const row = byId.get(move.taskId)!;
      if ((move.startTo ?? row.startDate ?? '') > move.to) throw unprocessable('Eine Aufgabe beginnt nach ihrem geplanten Fälligkeitstermin.');
      changes.push({ ...move, version: row.version + 1 });
    }
    await writeScheduleDates(tx, ctx, input.opId, changes.map(c => ({
      taskId: c.taskId, version: c.version - 1, dueDate: c.to, ...(c.startTo ? { startDate: c.startTo } : {}),
    })));
    return { changes, operationId: input.opId };
  });
}

export async function undo(ctx: ProjectCtx, input: { operationId: string; opId: string }) {
  allowed(ctx);
  return runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.schedule.undo', request: input }, 200, async tx => {
    const [previous] = await tx.select({ response: operation.response }).from(operation).where(and(eq(operation.scope, ctx.workspaceId), eq(operation.actorId, ctx.actor.id), eq(operation.opId, input.operationId), eq(operation.kind, 'task.schedule')));
    const response = previous?.response as { changes?: { taskId: string; from: string | null; to: string; startFrom?: string | null; startTo?: string; version: number }[] } | null;
    if (!response?.changes?.length) throw unprocessable('Es gibt keine Terminverschiebung zum Rückgängigmachen.');
    const state = await graph(tx, ctx);
    const byId = new Map(state.rows.map(row => [row.id, row]));
    if (response.changes.some(change => byId.get(change.taskId)?.version !== change.version || byId.get(change.taskId)?.dueDate !== change.to || (change.startTo && byId.get(change.taskId)?.startDate !== change.startTo))) throw versionConflict(null);
    await writeScheduleDates(tx, ctx, input.opId, response.changes.map(c => ({
      taskId: c.taskId, version: c.version, dueDate: c.from, ...(c.startTo ? { startDate: c.startFrom ?? null } : {}),
    })));
    return { restored: response.changes.length };
  });
}
