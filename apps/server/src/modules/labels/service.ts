import { and, eq } from 'drizzle-orm';
import type { LabelDto } from '@werft/contracts';
import { notFound, versionConflict } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as repo from '../tasks/repository.js';
import type { ProjectCtx } from '../tasks/service.js';

const { label } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

async function emitLabel(tx: Tx, ctx: ProjectCtx, opId: string, dto: LabelDto) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'label.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto });
}

async function lock(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx.select().from(label).where(and(eq(label.projectId, ctx.projectId), eq(label.id, id))).for('update');
  if (!row) throw notFound('Dieses Label gibt es nicht mehr.');
  return row;
}

/** Labels je Projekt (Paket P8): entstehen beim Zuweisen („Label ‚X‘ anlegen“), Farben aus fester Auswahl */
export async function create(ctx: ProjectCtx, input: { opId: string; name: string; color: string }) {
  const { opId, ...request } = input;
  return runOperation<LabelDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'label.create', request: { projectId: ctx.projectId, ...request } }, 201, (tx) =>
    insertLabel(tx, ctx, opId, input),
  );
}

/** Label innerhalb einer laufenden Operation anlegen (auch für den Aufgaben-Import, 0.63) */
export async function insertLabel(tx: Tx, ctx: ProjectCtx, opId: string, input: { name: string; color: string }): Promise<LabelDto> {
  const [row] = await tx.insert(label).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, name: input.name, color: input.color }).returning();
  const dto = repo.toLabelDto(row!);
  await emitLabel(tx, ctx, opId, dto);
  return dto;
}

export async function update(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; color?: string } }) {
  const { opId, ...request } = input;
  return runOperation<LabelDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'label.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toLabelDto(row));
    const [u] = await tx
      .update(label)
      .set({ name: input.patch.name ?? row.name, color: input.patch.color ?? row.color, version: row.version + 1 })
      .where(eq(label.id, id))
      .returning();
    const dto = repo.toLabelDto(u!);
    await emitLabel(tx, ctx, opId, dto);
    return dto;
  });
}

/** Label löschen: verschwindet von allen Aufgaben (die Aufgaben selbst bleiben unverändert) */
export async function remove(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'label.remove', request: { id } }, 200, async (tx) => {
    await lock(tx, ctx, id);
    await tx.delete(label).where(eq(label.id, id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'label.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id } });
    return { removed: true as const };
  });
}
