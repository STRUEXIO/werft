import { and, asc, eq } from 'drizzle-orm';
import type { SectionDto } from '@werft/contracts';
import { keyBetween, PositionCollisionError } from '@werft/domain';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as repo from '../tasks/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { ctxSeesStructure } from '../access/service.js';

const { section, task } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Bereich der Liste (P15) – Abschnitte gehören zu ihrer Liste */
async function listArea(tx: Tx, listId: string) {
  const [r] = await tx.select({ areaId: schema.taskList.areaId }).from(schema.taskList).where(eq(schema.taskList.id, listId));
  return r?.areaId ?? null;
}

async function emitSection(tx: Tx, ctx: ProjectCtx, opId: string, dto: SectionDto, meta?: Record<string, unknown>) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'section.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: meta ?? null, area: await listArea(tx, dto.listId) });
}

async function siblings(tx: Tx, listId: string) {
  return tx.select().from(section).where(eq(section.listId, listId)).orderBy(asc(section.position), asc(section.id));
}

async function lockSection(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx.select().from(section).where(and(eq(section.projectId, ctx.projectId), eq(section.id, id))).for('update');
  if (!row) throw notFound('Diesen Abschnitt gibt es nicht mehr.');
  return row;
}

/** Abschnitt anlegen – am Ende der Liste (Paket P8) */
export async function create(ctx: ProjectCtx, input: { opId: string; listId: string; name: string }) {
  const { opId, ...request } = input;
  return runOperation<SectionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'section.create', request }, 201, async (tx) => {
    const list = await repo.getList(tx, ctx.projectId, input.listId, true);
    if (!list || !ctxSeesStructure(ctx, list.areaId)) throw notFound('Diese Liste gibt es in diesem Projekt nicht.');
    const all = await siblings(tx, list.id);
    const [row] = await tx
      .insert(section)
      .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, listId: list.id, name: input.name, position: keyBetween(all.at(-1)?.position ?? null, null) })
      .returning();
    const dto = repo.toSectionDto(row!);
    await emitSection(tx, ctx, opId, dto, { action: 'section-created', name: input.name });
    return dto;
  });
}

export async function update(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string } }) {
  const { opId, ...request } = input;
  return runOperation<SectionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'section.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockSection(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toSectionDto(row));
    const [u] = await tx.update(section).set({ name: input.patch.name ?? row.name, version: row.version + 1 }).where(eq(section.id, id)).returning();
    const dto = repo.toSectionDto(u!);
    await emitSection(tx, ctx, opId, dto);
    return dto;
  });
}

export async function move(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; afterId?: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<SectionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'section.move', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockSection(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toSectionDto(row));
    const others = (await siblings(tx, row.listId)).filter((x) => x.id !== id);
    const find = (x?: string | null) => (x ? others.find((o) => o.id === x) : undefined);
    const after = find(input.afterId);
    const before = find(input.beforeId);
    if ((input.afterId && !after) || (input.beforeId && !before)) throw unprocessable('Der Nachbar liegt nicht in dieser Liste.');
    let position: string;
    try {
      if (after) position = keyBetween(after.position, before?.position ?? others[others.indexOf(after) + 1]?.position ?? null);
      else if (before) position = keyBetween(others[others.indexOf(before) - 1]?.position ?? null, before.position);
      else position = keyBetween(others.at(-1)?.position ?? null, null);
    } catch (err) {
      if (!(err instanceof PositionCollisionError)) throw err;
      position = keyBetween(others.at(-1)?.position ?? null, null);
    }
    const [u] = await tx.update(section).set({ position, version: row.version + 1 }).where(eq(section.id, id)).returning();
    const dto = repo.toSectionDto(u!);
    await emitSection(tx, ctx, opId, dto);
    return dto;
  });
}

/**
 * Abschnitt auflösen (Rückweg): seine Aufgaben bleiben in der Liste und stehen danach ohne Abschnitt. Ein Ereignis für
 * alle; Clients laden die Aufgaben gezielt neu.
 */
export async function dissolve(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ moved: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'section.remove', request: { id } }, 200, async (tx) => {
    const row = await lockSection(tx, ctx, id);
    const moved = await tx
      .update(task)
      .set({ sectionId: null, updatedAt: new Date() })
      .where(and(eq(task.listId, row.listId), eq(task.sectionId, id)))
      .returning({ id: task.id });
    await tx.delete(section).where(eq(section.id, id));
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: 'section.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: id,
      payload: { id, listId: row.listId },
      meta: { action: 'section-removed', name: row.name },
      area: await listArea(tx, row.listId),
    });
    return { moved: moved.length };
  });
}
