import { and, asc, eq, sql } from 'drizzle-orm';
import { signal } from '../automations/signal.js';
import type { ChecklistItemDto, TaskDto } from '@werft/contracts';
import { CHECKLIST_MAX, keyBetween, keysBetween, PositionCollisionError } from '@werft/domain';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as taskRepo from '../tasks/repository.js';
import { areaOfTask, emitParentCounts, insertSubtask, markContent, type ProjectCtx } from '../tasks/service.js';

const { checklistItem } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

const toDto = (r: typeof checklistItem.$inferSelect): ChecklistItemDto => ({ id: r.id, taskId: r.taskId, text: r.text, done: r.done, position: r.position, version: r.version });

export async function list(projectId: string, taskId: string): Promise<ChecklistItemDto[]> {
  const rows = await db
    .select()
    .from(checklistItem)
    .where(and(eq(checklistItem.projectId, projectId), eq(checklistItem.taskId, taskId)))
    .orderBy(asc(checklistItem.position), asc(checklistItem.id));
  return rows.map(toDto);
}

async function emitItem(tx: Tx, ctx: ProjectCtx, opId: string, dto: ChecklistItemDto) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'checklist.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: await areaOfTask(tx, dto.taskId), task: dto.taskId });
  await emitParentCounts(tx, ctx, opId, dto.taskId);
}

async function lock(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx.select().from(checklistItem).where(and(eq(checklistItem.projectId, ctx.projectId), eq(checklistItem.id, id))).for('update');
  if (!row) throw notFound('Diesen Punkt gibt es nicht mehr.');
  return row;
}

async function items(tx: Tx, taskId: string) {
  return tx.select().from(checklistItem).where(eq(checklistItem.taskId, taskId)).orderBy(asc(checklistItem.position), asc(checklistItem.id));
}

/** Punkt anlegen (Paket P8): am Ende oder nach einem bestimmten Punkt */
export async function create(ctx: ProjectCtx, taskId: string, input: { opId: string; text: string; afterId?: string }) {
  const { opId, ...request } = input;
  return runOperation<ChecklistItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'checklist.create', request: { taskId, ...request } }, 201, async (tx) => {
    const t = await taskRepo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!t) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    const all = await items(tx, taskId);
    if (all.length >= CHECKLIST_MAX) throw unprocessable(`Höchstens ${CHECKLIST_MAX} Punkte je Checkliste.`);
    const after = input.afterId ? all.find((x) => x.id === input.afterId) : undefined;
    const position = after ? keyBetween(after.position, all[all.indexOf(after) + 1]?.position ?? null) : keyBetween(all.at(-1)?.position ?? null, null);
    const [row] = await tx.insert(checklistItem).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, text: input.text, position }).returning();
    await markContent(tx, taskId);
    const dto = toDto(row!);
    await emitItem(tx, ctx, opId, dto);
    return dto;
  });
}

/**
 * Punkte einer NEUEN Aufgabe innerhalb einer laufenden Operation anlegen (Aufgaben-Import, 0.63): in Reihenfolge,
 * höchstens CHECKLIST_MAX, Zähler einmal am Ende.
 */
export async function insertItems(tx: Tx, ctx: ProjectCtx, opId: string, taskId: string, list: { text: string; done: boolean }[]): Promise<void> {
  const take = list.slice(0, CHECKLIST_MAX);
  if (!take.length) return;
  const keys = keysBetween(null, null, take.length);
  const rows = await tx
    .insert(checklistItem)
    .values(take.map((it, i) => ({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, text: it.text, done: it.done, position: keys[i]! })))
    .returning();
  const area = await areaOfTask(tx, taskId);
  for (const r of rows) {
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'checklist.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: toDto(r), area, task: taskId });
  }
  await emitParentCounts(tx, ctx, opId, taskId);
}

export async function update(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { text?: string; done?: boolean } }) {
  const { opId, ...request } = input;
  return runOperation<ChecklistItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'checklist.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    // Abhaken ist idempotent und konfliktfrei; nur der Text braucht die Versionsprüfung
    if (input.patch.text !== undefined && row.version !== input.expectedVersion) throw versionConflict(toDto(row));
    if (input.patch.text !== undefined && input.patch.text !== row.text) await markContent(tx, row.taskId);
    const [u] = await tx
      .update(checklistItem)
      .set({ text: input.patch.text ?? row.text, done: input.patch.done ?? row.done, version: row.version + 1 })
      .where(eq(checklistItem.id, id))
      .returning();
    const dto = toDto(u!);
    await emitItem(tx, ctx, opId, dto);
    // ADR 0377: Checkliste komplett abgehakt – nur beim Haken, der den letzten offenen Punkt schließt
    if (input.patch.done === true && !row.done) {
      const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(checklistItem).where(and(eq(checklistItem.taskId, row.taskId), eq(checklistItem.done, false)));
      if ((open?.n ?? 0) === 0) await signal(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, trigger: 'task.checklistDone', target: { kind: 'task', id: row.taskId }, key: `${row.taskId}:cl:${id}:${dto.version}`, actorId: ctx.actor.id });
    }
    return dto;
  });
}

export async function move(ctx: ProjectCtx, id: string, input: { opId: string; afterId?: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<ChecklistItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'checklist.move', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    const others = (await items(tx, row.taskId)).filter((x) => x.id !== id);
    const after = input.afterId ? others.find((o) => o.id === input.afterId) : undefined;
    const before = input.beforeId ? others.find((o) => o.id === input.beforeId) : undefined;
    let position: string;
    try {
      if (after) position = keyBetween(after.position, before?.position ?? others[others.indexOf(after) + 1]?.position ?? null);
      else if (before) position = keyBetween(others[others.indexOf(before) - 1]?.position ?? null, before.position);
      else position = keyBetween(others.at(-1)?.position ?? null, null);
    } catch (err) {
      if (!(err instanceof PositionCollisionError)) throw err;
      position = keyBetween(others.at(-1)?.position ?? null, null);
    }
    const [u] = await tx.update(checklistItem).set({ position, version: row.version + 1 }).where(eq(checklistItem.id, id)).returning();
    const dto = toDto(u!);
    await emitItem(tx, ctx, opId, dto);
    return dto;
  });
}

export async function remove(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<ChecklistItemDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'checklist.remove', request: { id } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    await tx.delete(checklistItem).where(eq(checklistItem.id, id));
    await markContent(tx, row.taskId);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'checklist.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id, taskId: row.taskId }, area: await areaOfTask(tx, row.taskId), task: row.taskId });
    await emitParentCounts(tx, ctx, opId, row.taskId);
    return toDto(row);
  });
}

/**
 * Punkt zur Unteraufgabe aufwerten (Bedienregeln „Checklistenpunkt aufwerten“): Text und Erledigt-Zustand bleiben,
 * der Punkt verschwindet aus der Checkliste – alles in einer Operation.
 */
export async function promote(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'checklist.promote', request: { id } }, 201, async (tx) => {
    const row = await lock(tx, ctx, id);
    const dto = await insertSubtask(tx, ctx, opId, row.taskId, { title: row.text, done: row.done });
    await tx.delete(checklistItem).where(eq(checklistItem.id, id));
    await markContent(tx, row.taskId);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'checklist.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id, taskId: row.taskId }, area: await areaOfTask(tx, row.taskId), task: row.taskId });
    await emitParentCounts(tx, ctx, opId, row.taskId);
    return dto;
  });
}
