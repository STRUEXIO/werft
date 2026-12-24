import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { and, asc, eq } from 'drizzle-orm';
import type { PlanDto, PlanElement, PlanSeatingDto } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { ctxSees, type Access } from '../access/service.js';
import { touchActivity } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { tableNames, tableOccupancy } from '../people/seating.js';
import { renderPlanPdf } from './pdf.js';

/**
 * ADR 0357: plans in their own tool. Everyone in the project sees the plans of the areas they see (guests when the
 * tool is shared with them, read-only); leads and members with „Bearbeiten“ draw. A background picture is stored as a
 * normalised JPEG (at most 2400 px, EXIF rotation applied, transparency on white).
 */
export type PlanCtx = ProjectCtx & { role: string; access: Access };
type Row = typeof schema.projectPlan.$inferSelect;
const { projectPlan } = schema;
const PLANS_MAX = 200;

function writer(ctx: PlanCtx) {
  if (ctx.role === 'guest' || (ctx.access.stage && ctx.access.stage !== 'edit')) throw forbidden('Pläne zeichnen Projektleitung und Mitglieder mit „Bearbeiten“.');
}
export const canDraw = (ctx: PlanCtx) => ctx.role !== 'guest' && (!ctx.access.stage || ctx.access.stage === 'edit');

export function toDto(r: Row, seating: PlanSeatingDto | null = null): PlanDto {
  return {
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    eventId: r.eventId,
    title: r.title,
    width: r.width,
    height: r.height,
    grid: r.grid,
    notes: r.notes,
    elements: r.elements,
    backgroundUrl: r.storageKey ? `/api/projects/${r.projectId}/plans/${r.id}/background?v=${r.updatedAt.getTime()}` : null,
    seating,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

/** DTOs with the occupancy of their events' guest-list tables (one query for all) */
export async function dtos(q: Tx | typeof db, rows: Row[]): Promise<PlanDto[]> {
  const occ = await tableOccupancy(q, rows.map((r) => r.eventId).filter((x): x is string => !!x));
  return rows.map((r) => toDto(r, r.eventId ? (occ.get(r.eventId) ?? null) : null));
}
async function emitChanged(tx: Tx, ctx: PlanCtx, opId: string, r: Row, created = false) {
  const dto = (await dtos(tx, [r]))[0]!;
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'floorplan.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { id: r.id, version: r.version }, area: r.areaId, ...(created ? { meta: { action: 'plan-created', name: r.title } } : {}) });
  await touchActivity(tx, ctx.projectId);
  return dto;
}

async function visible(q: Tx | typeof db, ctx: PlanCtx, id: string, lock = false) {
  const base = q.select().from(projectPlan).where(and(eq(projectPlan.id, id), eq(projectPlan.projectId, ctx.projectId)));
  const [row] = lock ? await (base as unknown as { for: (m: 'update') => Promise<Row[]> }).for('update') : await base;
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Diesen Plan gibt es nicht (mehr).');
  return row;
}

async function checkEvent(q: Tx | typeof db, ctx: PlanCtx, eventId: string | null | undefined) {
  if (!eventId) return;
  const [e] = await q.select({ areaId: schema.projectEvent.areaId }).from(schema.projectEvent).where(and(eq(schema.projectEvent.id, eventId), eq(schema.projectEvent.projectId, ctx.projectId)));
  if (!e || !ctxSees(ctx, e.areaId)) throw unprocessable('Diesen Termin gibt es hier nicht.', { eventId: ['unbekannt'] });
}

/** element ids must be unique – the editor relies on them; a guest-list table is on a plan at most once */
function checkElements(elements: PlanElement[]) {
  const ids = new Set<string>();
  const tables = new Set<string>();
  for (const e of elements) {
    if (ids.has(e.id)) throw unprocessable('Ein Element kommt doppelt vor.', { elements: ['doppelt'] });
    ids.add(e.id);
    if (e.tableId) {
      if (tables.has(e.tableId)) throw unprocessable('Ein Tisch der Gästeliste steht doppelt im Plan.', { elements: ['Tisch doppelt'] });
      tables.add(e.tableId);
    }
  }
}

export async function list(ctx: PlanCtx): Promise<PlanDto[]> {
  const rows = await db.select().from(projectPlan).where(eq(projectPlan.projectId, ctx.projectId)).orderBy(asc(projectPlan.createdAt)).limit(PLANS_MAX);
  return dtos(db, rows.filter((r) => ctxSees(ctx, r.areaId)));
}
export async function detail(ctx: PlanCtx, id: string) {
  return (await dtos(db, [await visible(db, ctx, id)]))[0]!;
}

export async function create(ctx: PlanCtx, input: { opId: string; id?: string; title: string; areaId?: string | null; eventId?: string | null; width: number; height: number; grid: boolean; elements: PlanElement[] }) {
  writer(ctx);
  checkElements(input.elements);
  return runOperation<PlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'plan.create', request: { projectId: ctx.projectId, ...input } }, 201, async (tx) => {
    const areaId = input.areaId ?? null;
    if (areaId) {
      const [a] = await tx.select({ id: schema.area.id }).from(schema.area).where(and(eq(schema.area.id, areaId), eq(schema.area.projectId, ctx.projectId)));
      if (!a || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es hier nicht.', { areaId: ['unbekannt'] });
    }
    await checkEvent(tx, ctx, input.eventId);
    const [n] = await tx.select({ id: projectPlan.id }).from(projectPlan).where(eq(projectPlan.projectId, ctx.projectId)).offset(PLANS_MAX - 1).limit(1);
    if (n) throw unprocessable(`Höchstens ${PLANS_MAX} Pläne je Projekt.`);
    const [row] = await tx
      .insert(projectPlan)
      .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, eventId: input.eventId ?? null, title: input.title, width: input.width, height: input.height, grid: input.grid, elements: input.elements, createdBy: ctx.actor.id })
      .onConflictDoNothing()
      .returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return emitChanged(tx, ctx, input.opId, row, true);
  });
}

export async function update(ctx: PlanCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<Pick<Row, 'title' | 'eventId' | 'width' | 'height' | 'grid' | 'notes' | 'elements'>> }) {
  writer(ctx);
  if (input.patch.elements) checkElements(input.patch.elements);
  return runOperation<PlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'plan.update', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (row.version !== input.expectedVersion) throw versionConflict((await dtos(tx, [row]))[0]);
    if (input.patch.eventId) await checkEvent(tx, ctx, input.patch.eventId);
    const [next] = await tx.update(projectPlan).set({ ...input.patch, updatedAt: new Date(), version: row.version + 1 }).where(eq(projectPlan.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, next!);
  });
}

/** A copy (e.g. the same hall for the next day) – with its own copy of the background */
export async function copy(ctx: PlanCtx, id: string, input: { opId: string; id?: string; title?: string }) {
  writer(ctx);
  const src = await visible(db, ctx, id);
  const key = src.storageKey ? `${ctx.workspaceId}/${randomUUID()}` : null;
  if (key) await files.storeBuffer(await files.readAll(src.storageKey!), key);
  try {
    const r = await runOperation<PlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'plan.copy', request: { id, ...input } }, 201, async (tx) => {
      const row = await visible(tx, ctx, id);
      const [next] = await tx
        .insert(projectPlan)
        .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId: row.areaId, eventId: row.eventId, title: input.title ?? `${row.title} (Kopie)`.slice(0, 200), width: row.width, height: row.height, grid: row.grid, notes: row.notes, elements: row.elements, storageKey: key, createdBy: ctx.actor.id })
        .onConflictDoNothing()
        .returning();
      if (!next) throw unprocessable('Diese Kennung ist schon vergeben.');
      return emitChanged(tx, ctx, input.opId, next, true);
    });
    if (r.replayed && key) await files.remove(key).catch(() => {});
    return r;
  } catch (err) {
    if (key) await files.remove(key).catch(() => {});
    throw err;
  }
}

export async function remove(ctx: PlanCtx, id: string, opId: string) {
  writer(ctx);
  let key: string | null = null;
  const r = await runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'plan.remove', request: { id } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    key = row.storageKey;
    await tx.delete(projectPlan).where(eq(projectPlan.id, id));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'floorplan.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId, meta: { action: 'plan-removed', name: row.title } });
    return { id };
  });
  if (!r.replayed && key) await files.remove(key).catch(() => {});
  return r;
}

/**
 * Background picture: a photo, scan or a page of a PDF (the browser draws PDF pages to an image first). The plan
 * takes the picture's proportions; elements keep their places.
 */
export async function setBackground(ctx: PlanCtx, id: string, input: { opId: string; data: Uint8Array }) {
  writer(ctx);
  await visible(db, ctx, id);
  let img: { data: Buffer; width: number; height: number };
  try {
    const { data, info } = await sharp(input.data, { failOn: 'error', limitInputPixels: 80_000_000 }).rotate().flatten({ background: '#ffffff' }).resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    img = { data, width: info.width, height: info.height };
  } catch {
    throw unprocessable('Das ist kein Bild, das Werft lesen kann (JPEG, PNG, WebP oder eine PDF-Seite).');
  }
  const key = `${ctx.workspaceId}/${randomUUID()}`;
  await files.storeBuffer(img.data, key);
  let old: string | null = null;
  try {
    const r = await runOperation<PlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'plan.background', request: { id, size: input.data.length } }, 200, async (tx) => {
      const row = await visible(tx, ctx, id, true);
      old = row.storageKey;
      // the longer side keeps the plan's longer side; the other follows the picture
      const long = Math.max(row.width, row.height);
      const width = img.width >= img.height ? long : Math.max(200, Math.round((long * img.width) / img.height));
      const height = img.width >= img.height ? Math.max(200, Math.round((long * img.height) / img.width)) : long;
      const [next] = await tx.update(projectPlan).set({ storageKey: key, width, height, grid: false, updatedAt: new Date(), version: row.version + 1 }).where(eq(projectPlan.id, id)).returning();
      return emitChanged(tx, ctx, input.opId, next!);
    });
    if (r.replayed) await files.remove(key).catch(() => {});
    else if (old) await files.remove(old).catch(() => {});
    return r;
  } catch (err) {
    await files.remove(key).catch(() => {});
    throw err;
  }
}

export async function clearBackground(ctx: PlanCtx, id: string, opId: string) {
  writer(ctx);
  let old: string | null = null;
  const r = await runOperation<PlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'plan.background.clear', request: { id } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    old = row.storageKey;
    const [next] = await tx.update(projectPlan).set({ storageKey: null, grid: true, updatedAt: new Date(), version: row.version + 1 }).where(eq(projectPlan.id, id)).returning();
    return emitChanged(tx, ctx, opId, next!);
  });
  if (!r.replayed && old) await files.remove(old).catch(() => {});
  return r;
}

export async function background(ctx: PlanCtx, id: string, thumb: boolean) {
  const row = await visible(db, ctx, id);
  if (!row.storageKey) throw notFound();
  return backgroundBytes(row.storageKey, thumb);
}
export async function backgroundBytes(key: string, thumb: boolean) {
  const data = await files.readAll(key);
  return thumb ? await sharp(data).resize({ width: 480, height: 480, fit: 'inside' }).jpeg({ quality: 70 }).toBuffer() : data;
}

export function fileName(row: Pick<Row, 'title'>) {
  return `${row.title.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'Plan'}.pdf`;
}
/** PDF; with person data rights the legend names who sits at each guest-list table */
export async function pdf(ctx: PlanCtx, id: string) {
  const row = await visible(db, ctx, id);
  const names = row.eventId ? await tableNames(ctx, row.eventId) : null;
  return { name: fileName(row), data: await pdfOf(row, names) };
}
export async function pdfOf(row: Row, names: Map<string, string[]> | null = null) {
  const bg = row.storageKey ? await files.readAll(row.storageKey) : null;
  const [dto] = await dtos(db, [row]);
  return renderPlanPdf({ title: row.title, width: row.width, height: row.height, grid: row.grid, notes: row.notes, elements: row.elements, seating: dto!.seating }, bg, names);
}
