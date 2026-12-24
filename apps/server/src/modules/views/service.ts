import { and, asc, eq, or } from 'drizzle-orm';
import type { SavedViewDto, ViewFilters } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import type { ProjectRole } from '@werft/domain';
import type { ProjectCtx as BaseCtx } from '../tasks/service.js';

type ProjectCtx = BaseCtx & { role: ProjectRole };

/**
 * Gespeicherte Ansichten (P25, ADR 0028): Filter der Tabelle unter einem Namen – persönlich oder für alle im Projekt.
 * Ändern und löschen darf der Eigentümer; geteilte Ansichten auch die Projektleitung. Gäste speichern nur für sich.
 * Ereignis nur bei geteilten Ansichten (persönliche gehen niemanden sonst etwas an).
 */
const { savedView } = schema;
type Q = Tx | typeof db;
export const VIEWS_MAX = 30;

function toDto(r: typeof savedView.$inferSelect, me: string): SavedViewDto {
  return { id: r.id, projectId: r.projectId, name: r.name, filters: r.filters, shared: r.shared, ownerId: r.ownerId, mine: r.ownerId === me, version: r.version };
}

export async function list(q: Q, ctx: ProjectCtx): Promise<SavedViewDto[]> {
  const rows = await q
    .select()
    .from(savedView)
    .where(and(eq(savedView.projectId, ctx.projectId), or(eq(savedView.ownerId, ctx.actor.id), eq(savedView.shared, true))))
    .orderBy(asc(savedView.createdAt), asc(savedView.id));
  return rows.map((r) => ({ ...toDto(r, ctx.actor.id), mine: r.ownerId === ctx.actor.id || (r.shared && ctx.role === 'lead') }));
}

async function emitView(tx: Tx, ctx: ProjectCtx, opId: string, id: string, removed = false) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: removed ? 'view.removed' : 'view.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { id } });
}

export async function create(ctx: ProjectCtx, input: { opId: string; name: string; filters: ViewFilters; shared: boolean }) {
  const { opId, ...request } = input;
  const shared = input.shared && ctx.role !== 'guest';
  return runOperation<SavedViewDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'view.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const mine = await tx.select({ id: savedView.id }).from(savedView).where(and(eq(savedView.projectId, ctx.projectId), eq(savedView.ownerId, ctx.actor.id)));
    if (mine.length >= VIEWS_MAX) throw unprocessable(`Höchstens ${VIEWS_MAX} eigene Ansichten je Projekt.`);
    const [row] = await tx.insert(savedView).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, ownerId: ctx.actor.id, name: input.name, filters: input.filters, shared }).returning();
    if (shared) await emitView(tx, ctx, opId, row!.id);
    return { ...toDto(row!, ctx.actor.id), mine: true };
  });
}

async function lockOwn(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx
    .select()
    .from(savedView)
    .where(and(eq(savedView.id, id), eq(savedView.projectId, ctx.projectId)))
    .for('update');
  // Fremde persönliche Ansichten gibt es für andere nicht (404)
  if (!row || (!row.shared && row.ownerId !== ctx.actor.id)) throw notFound('Diese Ansicht gibt es nicht mehr.');
  if (row.ownerId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Diese Ansicht darf nur ändern, wer sie angelegt hat, oder die Projektleitung.');
  return row;
}

export async function update(ctx: ProjectCtx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; filters?: ViewFilters; shared?: boolean } }) {
  const { opId, ...request } = input;
  return runOperation<SavedViewDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'view.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockOwn(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(toDto(row, ctx.actor.id));
    const p = input.patch;
    const shared = p.shared === undefined ? row.shared : p.shared && ctx.role !== 'guest';
    const [u] = await tx
      .update(savedView)
      .set({ name: p.name ?? row.name, filters: p.filters ?? row.filters, shared, version: row.version + 1 })
      .where(eq(savedView.id, id))
      .returning();
    if (row.shared || shared) await emitView(tx, ctx, opId, id, row.shared && !shared && u!.ownerId !== ctx.actor.id);
    return { ...toDto(u!, ctx.actor.id), mine: true };
  });
}

export async function remove(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ ok: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'view.remove', request: { id } }, 200, async (tx) => {
    const row = await lockOwn(tx, ctx, id);
    await tx.delete(savedView).where(eq(savedView.id, id));
    if (row.shared) await emitView(tx, ctx, opId, id, true);
    return { ok: true };
  });
}
