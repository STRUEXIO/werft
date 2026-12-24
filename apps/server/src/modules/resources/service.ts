import { and, asc, eq, gt, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { BookingDto, BookingState, ResourceDto, ResourceKind, ResourcesDto, SharedResourceDto, ShiftDto, ShiftState, Slot, SlotDto } from '@werft/contracts';
import { isLinkGuestEmail, utcToZoned, zonedToUtc } from '@werft/domain';
import { AppError, forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaOf, ctxSees, seesIntake, type Access, seesData } from '../access/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { defaultZone, resolveWhen } from '../schedule/service.js';
import type { ProjectCtx } from '../tasks/service.js';
const cl = schema.contentLink;
/** ADR 0117: Verknüpfungen eines gelöschten Kontakts/Einsatzes mit entfernen (keine verwaisten Verweise) */
const dropLinks = (tx: Tx, kind: 'contact' | 'shift', id: string) => tx.delete(cl).where(or(and(eq(cl.aKind, kind), eq(cl.aId, id)), and(eq(cl.bKind, kind), eq(cl.bId, id))));


/**
 * Ressourcen & Einsätze (W6/G09 Stufe 1, ADR 0083). Planen (Ressourcen, Buchungen, Einsätze) dürfen Leitung und
 * Mitglieder mit „Bearbeiten“; alle anderen sehen nur ihre eigenen Einsätze (Treffpunkt, Anweisung, Material) und
 * sagen zu oder ab. Bestätigte Buchungen werden unter Sperre der Ressource geprüft – nie nur im Browser.
 */
export type ResourcesCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { projectResource, resourceBooking, projectShift, projectEvent } = schema;
type Resource = typeof projectResource.$inferSelect;
type Booking = typeof resourceBooking.$inferSelect;
type Shift = typeof projectShift.$inferSelect;
type Action = 'resource-created' | 'booking-created' | 'booking-cancelled' | 'shift-created' | 'shift-assigned' | 'shift-confirmed' | 'shift-declined';
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

// ADR 0237: planen bzw. die ganze Planung sehen – Gäste nur ausdrücklich freigegeben (dann nur lesen)
export const plans = (ctx: { access?: Access }) => seesData(ctx.access, 'resources');
function requirePlanner(ctx: ResourcesCtx) {
  if (!plans(ctx)) throw forbidden('Ressourcen und Einsätze planen Leitung und Mitglieder mit „Bearbeiten“.');
}

/* ---------- Zeit ---------- */

function slotOf(when: Slot) {
  const r = resolveWhen({ allDay: false, ...when });
  return { startAt: r.startAt!, endAt: r.endAt!, timeZone: r.timeZone };
}

function slotDto(startAt: Date, endAt: Date, timeZone: string): SlotDto {
  const s = utcToZoned(startAt, timeZone);
  const e = utcToZoned(endAt, timeZone);
  return { startAt: startAt.toISOString(), endAt: endAt.toISOString(), startDay: s.day, startTime: s.time, endDay: e.day, endTime: e.time, timeZone };
}

const fmt = (d: Date, zone: string) => {
  const z = utcToZoned(d, zone);
  return `${z.day.slice(8, 10)}.${z.day.slice(5, 7)}.${z.day.slice(0, 4)} ${z.time}`;
};
const span = (a: Date, b: Date, zone: string) => {
  const s = utcToZoned(a, zone);
  const e = utcToZoned(b, zone);
  return s.day === e.day ? `${fmt(a, zone)}–${e.time}` : `${fmt(a, zone)} – ${fmt(b, zone)}`;
};

/* ---------- DTOs ---------- */

const resourceDto = (r: Resource): ResourceDto => ({ id: r.id, projectId: r.projectId, areaId: r.areaId, name: r.name, kind: r.kind as ResourceKind, units: r.units, bufferMinutes: r.bufferMinutes, note: r.note, archived: r.archived, version: r.version });

async function eventTitles(q: Q, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, { title: string; cancelled: boolean; areaId: string | null }>();
  if (!want.length) return m;
  for (const e of await q.select({ id: projectEvent.id, title: projectEvent.title, cancelledAt: projectEvent.cancelledAt, areaId: projectEvent.areaId }).from(projectEvent).where(inArray(projectEvent.id, want))) m.set(e.id, { title: e.title, cancelled: !!e.cancelledAt, areaId: e.areaId });
  return m;
}

function bookingDto(b: Booking, resource: Pick<Resource, 'name'>, ev: Map<string, { title: string; areaId: string | null }>, ctx: { access?: Access }): BookingDto {
  const e = b.eventId ? ev.get(b.eventId) : undefined;
  return {
    ...slotDto(b.startAt, b.endAt, b.timeZone),
    id: b.id,
    resourceId: b.resourceId,
    resourceName: resource.name,
    quantity: b.quantity,
    state: b.state as BookingState,
    responsibleId: b.responsibleId,
    eventId: e && ctxSees(ctx, e.areaId) ? b.eventId : null,
    eventTitle: e && ctxSees(ctx, e.areaId) ? e.title : null,
    note: b.note,
    cancelReason: b.cancelReason,
    version: b.version,
  };
}

function shiftDto(s: Shift, names: Map<string, string>, ev: Map<string, { title: string; cancelled: boolean; areaId: string | null }>, ctx: { access?: Access }): ShiftDto {
  const e = s.eventId ? ev.get(s.eventId) : undefined;
  const seen = !!e && ctxSees(ctx, e.areaId);
  return {
    ...slotDto(s.startAt, s.endAt, s.timeZone),
    id: s.id,
    projectId: s.projectId,
    areaId: s.areaId,
    title: s.title,
    userId: s.userId,
    userName: s.userId ? (names.get(s.userId) ?? null) : null,
    state: s.state as ShiftState,
    location: s.location,
    eventId: seen ? s.eventId : null,
    eventTitle: seen ? e.title : null,
    eventCancelled: seen ? e.cancelled : false,
    instructions: s.instructions,
    material: s.material,
    responseNote: s.responseNote,
    version: s.version,
  };
}

async function userNames(q: Q, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, string>();
  if (!want.length) return m;
  for (const u of await q.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, want))) m.set(u.id, u.name);
  return m;
}

async function shiftsDto(q: Q, ctx: ResourcesCtx, rows: Shift[]) {
  const names = await userNames(q, rows.map((s) => s.userId));
  const ev = await eventTitles(q, rows.map((s) => s.eventId));
  return rows.map((s) => shiftDto(s, names, ev, ctx));
}

async function bookingsDto(q: Q, ctx: ResourcesCtx, rows: Booking[], resources: Map<string, Resource>) {
  const ev = await eventTitles(q, rows.map((b) => b.eventId));
  return rows.flatMap((b) => {
    const r = resources.get(b.resourceId);
    return r ? [bookingDto(b, r, ev, ctx)] : [];
  });
}

/* ---------- Lesen ---------- */

/** Zeitraum (Tage in der Zone der Installation), höchstens 92 Tage */
export async function overview(ctx: ResourcesCtx, range: { from?: string; to?: string }): Promise<ResourcesDto> {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = range.from && day.test(range.from) ? range.from : null;
  const to = range.to && day.test(range.to) ? range.to : null;
  const fromAt = from ? slotOf({ startDay: from, startTime: '00:00', endTime: '00:01', pick: 'earlier' }).startAt : new Date(Date.now() - 86400000);
  let toAt = to ? slotOf({ startDay: to, startTime: '23:58', endTime: '23:59', pick: 'later' }).endAt : new Date(fromAt.getTime() + 60 * 86400000);
  if (toAt.getTime() - fromAt.getTime() > 92 * 86400000) toAt = new Date(fromAt.getTime() + 92 * 86400000);
  const planner = plans(ctx);
  const inRange = (t: { startAt: PgColumn; endAt: PgColumn }): SQL | undefined => and(lt(t.startAt, toAt), gt(t.endAt, fromAt));
  const shiftRows = (
    await db
      .select()
      .from(projectShift)
      .where(and(eq(projectShift.projectId, ctx.projectId), inRange(projectShift), planner ? undefined : eq(projectShift.userId, ctx.actor.id)))
      .orderBy(asc(projectShift.startAt), asc(projectShift.title))
  ).filter((s) => ctxSees(ctx, s.areaId));
  const shifts = await shiftsDto(db, ctx, shiftRows);
  if (!planner) return { planner, resources: [], bookings: [], shifts, busy: [] };
  // ADR 0096: eigene Ressourcen (nach Bereich) und die gemeinsamen der Arbeitsgruppe (nicht archiviert)
  const own = (await db.select().from(projectResource).where(eq(projectResource.projectId, ctx.projectId)).orderBy(asc(projectResource.name))).filter((r) => ctxSees(ctx, r.areaId));
  // archivierte gemeinsame nur, solange dieses Projekt dort Buchungen hat (sonst verschwänden sie samt Buchungen)
  const shared = await db
    .select()
    .from(projectResource)
    .where(and(isNull(projectResource.projectId), eq(projectResource.workspaceId, ctx.workspaceId), sql`(${projectResource.archived} = false or exists (select 1 from resource_booking b where b.resource_id = "project_resource"."id" and b.project_id = ${ctx.projectId} and b.state <> 'cancelled'))`))
    .orderBy(asc(projectResource.name));
  const res = [...own, ...shared];
  const byId = new Map(res.map((r) => [r.id, r]));
  // Buchungen NUR dieses Projekts – gemeinsame Ressourcen tragen auch Buchungen anderer Projekte
  const bookingRows = res.length ? await db.select().from(resourceBooking).where(and(inArray(resourceBooking.resourceId, res.map((r) => r.id)), eq(resourceBooking.projectId, ctx.projectId), inRange(resourceBooking))).orderBy(asc(resourceBooking.startAt)) : [];
  // Belegung durch andere Projekte: nur Zeit und Menge (Insel-Prinzip)
  const busyRows = shared.length
    ? await db
        .select({ resourceId: resourceBooking.resourceId, startAt: resourceBooking.startAt, endAt: resourceBooking.endAt, timeZone: resourceBooking.timeZone, quantity: resourceBooking.quantity })
        .from(resourceBooking)
        .where(and(inArray(resourceBooking.resourceId, shared.map((r) => r.id)), ne(resourceBooking.projectId, ctx.projectId), eq(resourceBooking.state, 'confirmed'), inRange(resourceBooking)))
        .orderBy(asc(resourceBooking.startAt))
    : [];
  const busy = busyRows.map((b) => ({ ...slotDto(b.startAt, b.endAt, b.timeZone), resourceId: b.resourceId, quantity: b.quantity }));
  return { planner, resources: res.map(resourceDto), bookings: await bookingsDto(db, ctx, bookingRows, byId), shifts, busy };
}

/* ---------- Ereignisse ---------- */

async function emitResource(tx: Tx, ctx: ResourcesCtx, opId: string, r: Resource, action?: Action, title?: string, excerpt?: string) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'resource.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { resourceId: r.id }, area: r.areaId, meta: action ? { action, title: title ?? r.name, ...(excerpt ? { excerpt } : {}) } : undefined });
  await touchActivity(tx, ctx.projectId);
}

async function emitShift(tx: Tx, ctx: Pick<ResourcesCtx, 'projectId' | 'workspaceId' | 'actor'>, opId: string, s: Shift, action?: Action, name?: string) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'shift.changed', actorId: ctx.actor.id, opId, entityId: s.id, payload: { shiftId: s.id }, area: s.areaId, meta: action ? { action, title: s.title, ...(name ? { name } : {}) } : undefined });
  await touchActivity(tx, ctx.projectId);
}

async function checkArea(tx: Tx, ctx: ResourcesCtx, areaId: string | null | undefined) {
  if (!areaId) return null;
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

async function checkEvent(tx: Tx, ctx: ResourcesCtx, eventId: string | null | undefined) {
  if (!eventId) return null;
  const [e] = await tx.select({ projectId: projectEvent.projectId, areaId: projectEvent.areaId }).from(projectEvent).where(eq(projectEvent.id, eventId));
  if (!e || e.projectId !== ctx.projectId || !ctxSees(ctx, e.areaId)) throw unprocessable('Diesen Termin gibt es nicht (mehr).', { eventId: ['unbekannt'] });
  return eventId;
}

async function checkResponsible(tx: Tx, ctx: ResourcesCtx, userId: string | null | undefined) {
  if (!userId) return null;
  const [m] = await tx.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, userId)));
  if (!m || m.role === 'guest') throw unprocessable('Verantwortlich sein kann nur ein Mitglied des Projekts.', { responsibleId: ['kein Mitglied'] });
  return userId;
}

/* ---------- Ressourcen ---------- */

/** Zum Buchen: eigene Ressource (mit Bereich) oder gemeinsame der eigenen Arbeitsgruppe – immer unter Sperre */
async function lockResource(tx: Tx, ctx: ResourcesCtx, id: string, own = false) {
  const [r] = await tx.select().from(projectResource).where(eq(projectResource.id, id)).for('update');
  const mine = !!r && r.projectId === ctx.projectId && ctxSees(ctx, r.areaId);
  const shared = !!r && !own && r.projectId === null && r.workspaceId === ctx.workspaceId;
  if (!mine && !shared) throw notFound('Diese Ressource gibt es nicht (mehr).');
  return r!;
}

export async function createResource(ctx: ResourcesCtx, input: { opId: string; id: string; name: string; kind: ResourceKind; units: number; bufferMinutes: number; note?: string | null; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<ResourceDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'resource.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requirePlanner(ctx);
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: projectResource.id }).from(projectResource).where(eq(projectResource.id, input.id));
    if (dup) throw idTaken();
    const [r] = await tx
      .insert(projectResource)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, name: input.name, kind: input.kind, units: input.units, bufferMinutes: input.bufferMinutes, note: input.note ?? null, createdBy: ctx.actor.id })
      .returning();
    await emitResource(tx, ctx, opId, r!, 'resource-created');
    return resourceDto(r!);
  });
}

/** höchste gleichzeitige Belegung durch bestätigte Buchungen im Fenster [from, to) */
function peak(rows: { startAt: Date; endAt: Date; quantity: number }[], from: Date, to: Date) {
  const pts: [number, number][] = [];
  for (const r of rows) {
    const s = Math.max(r.startAt.getTime(), from.getTime());
    const e = Math.min(r.endAt.getTime(), to.getTime());
    if (s < e) pts.push([s, r.quantity], [e, -r.quantity]);
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // halb offen: Ende vor Beginn am selben Zeitpunkt
  let cur = 0;
  let max = 0;
  for (const [, d] of pts) {
    cur += d;
    max = Math.max(max, cur);
  }
  return max;
}

/**
 * Verbindliche Prüfung (Ressource ist gesperrt): andere bestätigte Buchungen im Fenster samt Puffer beidseitig.
 * Exklusiv (1 Einheit): jede Überschneidung ist ein Konflikt; Menge: Spitze + eigene Menge ≤ Einheiten.
 */
async function assertFree(tx: Tx, r: Resource, startAt: Date, endAt: Date, quantity: number, except: string | null) {
  if (r.archived) throw unprocessable('Diese Ressource ist archiviert.', { resourceId: ['archiviert'] });
  if (quantity > r.units) throw unprocessable(`„${r.name}“ hat nur ${r.units} Einheit(en).`, { quantity: ['zu viel'] });
  const buf = r.bufferMinutes * 60000;
  const from = new Date(startAt.getTime() - buf);
  const to = new Date(endAt.getTime() + buf);
  const others = await tx
    .select({ startAt: resourceBooking.startAt, endAt: resourceBooking.endAt, quantity: resourceBooking.quantity, timeZone: resourceBooking.timeZone })
    .from(resourceBooking)
    .where(and(eq(resourceBooking.resourceId, r.id), eq(resourceBooking.state, 'confirmed'), lt(resourceBooking.startAt, to), gt(resourceBooking.endAt, from), except ? ne(resourceBooking.id, except) : undefined))
    .orderBy(asc(resourceBooking.startAt));
  const used = peak(others, from, to);
  if (used + quantity <= r.units) return;
  const zone = others[0]?.timeZone ?? defaultZone();
  const when = others.map((o) => span(o.startAt, o.endAt, zone)).slice(0, 3).join(', ');
  const buffer = r.bufferMinutes ? ` (mit ${r.bufferMinutes} Min. Puffer)` : '';
  const msg = r.units === 1 ? `„${r.name}“ ist in dieser Zeit schon belegt${buffer}: ${when}.` : `Von „${r.name}“ sind in dieser Zeit nur noch ${Math.max(0, r.units - used)} von ${r.units} frei${buffer}.`;
  throw new AppError(422, 'resource_conflict', msg, { fieldErrors: { when: ['belegt'] } });
}

export async function updateResource(ctx: ResourcesCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ name: string; kind: ResourceKind; units: number; bufferMinutes: number; note: string | null; archived: boolean }> }) {
  const { opId, ...request } = input;
  return runOperation<ResourceDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'resource.update', request: { id, ...request } }, 200, async (tx) => {
    requirePlanner(ctx);
    // gemeinsame Ressourcen ändert nur die Administration (ADR 0096)
    const r = await lockResource(tx, ctx, id, true);
    if (r.version !== input.expectedVersion) throw versionConflict(resourceDto(r));
    const next = { ...r, ...input.patch };
    if ((input.patch.units !== undefined && input.patch.units < r.units) || (input.patch.bufferMinutes !== undefined && input.patch.bufferMinutes > r.bufferMinutes)) {
      // weniger Einheiten oder mehr Puffer: kommende bestätigte Buchungen müssen weiter passen
      const future = await tx.select().from(resourceBooking).where(and(eq(resourceBooking.resourceId, id), eq(resourceBooking.state, 'confirmed'), gt(resourceBooking.endAt, new Date())));
      for (const b of future) await assertFree(tx, { ...next, archived: false }, b.startAt, b.endAt, b.quantity, b.id);
    }
    const [u] = await tx
      .update(projectResource)
      .set({ ...input.patch, version: r.version + 1, updatedAt: new Date() })
      .where(eq(projectResource.id, id))
      .returning();
    await emitResource(tx, ctx, opId, u!);
    return resourceDto(u!);
  });
}

/* ---------- Buchungen ---------- */

export async function createBooking(ctx: ResourcesCtx, input: { opId: string; id: string; resourceId: string; when: Slot; quantity: number; state: 'requested' | 'confirmed'; responsibleId?: string | null; eventId?: string | null; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<BookingDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'booking.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requirePlanner(ctx);
    const r = await lockResource(tx, ctx, input.resourceId);
    const [dup] = await tx.select({ id: resourceBooking.id }).from(resourceBooking).where(eq(resourceBooking.id, input.id));
    if (dup) throw idTaken();
    const slot = slotOf(input.when);
    if (input.state === 'confirmed') await assertFree(tx, r, slot.startAt, slot.endAt, input.quantity, null);
    else if (r.archived) throw unprocessable('Diese Ressource ist archiviert.', { resourceId: ['archiviert'] });
    const [b] = await tx
      .insert(resourceBooking)
      .values({ id: input.id, projectId: ctx.projectId, resourceId: r.id, ...slot, quantity: input.quantity, state: input.state, responsibleId: await checkResponsible(tx, ctx, input.responsibleId), eventId: await checkEvent(tx, ctx, input.eventId), note: input.note ?? null, createdBy: ctx.actor.id })
      .returning();
    await emitResource(tx, ctx, opId, r, 'booking-created', r.name, span(b!.startAt, b!.endAt, b!.timeZone));
    return bookingDto(b!, r, await eventTitles(tx, [b!.eventId]), ctx);
  });
}

export async function updateBooking(ctx: ResourcesCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ when: Slot; quantity: number; state: BookingState; responsibleId: string | null; eventId: string | null; note: string | null }>; reason?: string }) {
  const { opId, ...request } = input;
  return runOperation<BookingDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'booking.update', request: { id, ...request } }, 200, async (tx) => {
    requirePlanner(ctx);
    const [b0] = await tx.select({ resourceId: resourceBooking.resourceId }).from(resourceBooking).where(and(eq(resourceBooking.id, id), eq(resourceBooking.projectId, ctx.projectId)));
    if (!b0) throw notFound('Diese Buchung gibt es nicht (mehr).');
    const r = await lockResource(tx, ctx, b0.resourceId); // Sperre der Ressource zuerst – dieselbe Reihenfolge wie beim Anlegen
    const [b] = await tx.select().from(resourceBooking).where(eq(resourceBooking.id, id)).for('update');
    if (b!.version !== input.expectedVersion) throw versionConflict(bookingDto(b!, r, await eventTitles(tx, [b!.eventId]), ctx));
    const p = input.patch;
    const slot = p.when ? slotOf(p.when) : { startAt: b!.startAt, endAt: b!.endAt, timeZone: b!.timeZone };
    const state = p.state ?? b!.state;
    const quantity = p.quantity ?? b!.quantity;
    if (b!.state === 'cancelled' && state !== 'cancelled') throw unprocessable('Eine abgesagte Buchung bleibt abgesagt – lege bei Bedarf eine neue an.');
    if (state === 'confirmed') await assertFree(tx, r, slot.startAt, slot.endAt, quantity, id);
    const [u] = await tx
      .update(resourceBooking)
      .set({
        ...slot,
        quantity,
        state,
        ...(p.responsibleId !== undefined ? { responsibleId: await checkResponsible(tx, ctx, p.responsibleId) } : {}),
        ...(p.eventId !== undefined ? { eventId: await checkEvent(tx, ctx, p.eventId) } : {}),
        ...(p.note !== undefined ? { note: p.note } : {}),
        ...(state === 'cancelled' && b!.state !== 'cancelled' ? { cancelReason: input.reason ?? null } : {}),
        version: b!.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(resourceBooking.id, id))
      .returning();
    const cancelled = state === 'cancelled' && b!.state !== 'cancelled';
    await emitResource(tx, ctx, opId, r, cancelled ? 'booking-cancelled' : undefined, r.name, cancelled ? [span(u!.startAt, u!.endAt, u!.timeZone), input.reason].filter(Boolean).join(' – ') : undefined);
    return bookingDto(u!, r, await eventTitles(tx, [u!.eventId]), ctx);
  });
}

/** Terminabsage (ADR 0083): Buchungen des Termins werden nachvollziehbar freigegeben (abgesagt mit Grund) */
export async function releaseForEvent(tx: Tx, ctx: Pick<ResourcesCtx, 'projectId' | 'workspaceId' | 'actor'>, opId: string, eventId: string, eventTitle: string) {
  const rows = await tx
    .select({ b: resourceBooking, r: projectResource })
    .from(resourceBooking)
    .innerJoin(projectResource, eq(projectResource.id, resourceBooking.resourceId))
    .where(and(eq(resourceBooking.eventId, eventId), ne(resourceBooking.state, 'cancelled')));
  for (const { b, r } of rows) {
    await tx
      .update(resourceBooking)
      .set({ state: 'cancelled', cancelReason: `Termin „${eventTitle}“ abgesagt`, version: b.version + 1, updatedAt: new Date() })
      .where(eq(resourceBooking.id, b.id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'resource.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { resourceId: r.id }, area: r.areaId, meta: { action: 'booking-cancelled', title: r.name, excerpt: `${span(b.startAt, b.endAt, b.timeZone)} – Termin „${eventTitle}“ abgesagt` } });
  }
  return rows.length;
}

/* ---------- Einsätze ---------- */

/** Einteilen lässt sich, wer im Projekt ist (auch ein namentlicher Gast) und den Bereich sieht – keine neuen Rechte */
async function checkAssignee(tx: Tx, ctx: ResourcesCtx, userId: string | null | undefined, areaId: string | null) {
  if (!userId) return null;
  const [m] = await tx
    .select({ role: schema.projectMember.role, email: schema.user.email })
    .from(schema.projectMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId))
    .where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, userId)));
  if (!m || isLinkGuestEmail(m.email)) throw unprocessable('Einteilen lässt sich nur, wer im Projekt ist.', { userId: ['nicht im Projekt'] });
  const a = await accessFor(tx, ctx.projectId, userId, m.role);
  if (!a.sees(areaId)) throw unprocessable('Diese Person sieht den Bereich des Einsatzes nicht.', { userId: ['Bereich'] });
  return userId;
}

async function lockShift(tx: Tx, ctx: ResourcesCtx, id: string) {
  const [s] = await tx.select().from(projectShift).where(and(eq(projectShift.id, id), eq(projectShift.projectId, ctx.projectId))).for('update');
  if (!s || !ctxSees(ctx, s.areaId) || (!plans(ctx) && s.userId !== ctx.actor.id)) throw notFound('Diesen Einsatz gibt es nicht (mehr).');
  return s;
}

async function notifyAssigned(tx: Tx, ctx: ResourcesCtx, s: Shift) {
  if (!s.userId) return;
  await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, shiftId: s.id, kind: 'shift', actorId: ctx.actor.id, title: s.title, excerpt: [span(s.startAt, s.endAt, s.timeZone), s.location].filter(Boolean).join(' · '), userIds: [s.userId] });
}

async function oneShift(tx: Tx, ctx: ResourcesCtx, s: Shift) {
  return (await shiftsDto(tx, ctx, [s]))[0]!;
}

export async function createShift(ctx: ResourcesCtx, input: { opId: string; id: string; title: string; userId?: string | null; when: Slot; location?: string | null; eventId?: string | null; instructions?: string | null; material?: string | null; areaId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<ShiftDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'shift.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    requirePlanner(ctx);
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: projectShift.id }).from(projectShift).where(eq(projectShift.id, input.id));
    if (dup) throw idTaken();
    const userId = await checkAssignee(tx, ctx, input.userId, areaId);
    const [s] = await tx
      .insert(projectShift)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, title: input.title, userId, state: userId ? 'assigned' : 'open', ...slotOf(input.when), location: input.location ?? null, eventId: await checkEvent(tx, ctx, input.eventId), instructions: input.instructions ?? null, material: input.material ?? null, createdBy: ctx.actor.id })
      .returning();
    await emitShift(tx, ctx, opId, s!, 'shift-created');
    await notifyAssigned(tx, ctx, s!);
    return oneShift(tx, ctx, s!);
  });
}

export async function updateShift(ctx: ResourcesCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ title: string; userId: string | null; when: Slot; location: string | null; eventId: string | null; instructions: string | null; material: string | null }> }) {
  const { opId, ...request } = input;
  return runOperation<ShiftDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'shift.update', request: { id, ...request } }, 200, async (tx) => {
    requirePlanner(ctx);
    const s = await lockShift(tx, ctx, id);
    if (s.version !== input.expectedVersion) throw versionConflict(await oneShift(tx, ctx, s));
    const { when, userId: uid, eventId, ...rest } = input.patch;
    const reassigned = uid !== undefined && uid !== s.userId;
    const userId = reassigned ? await checkAssignee(tx, ctx, uid, s.areaId) : s.userId;
    const slot = when ? slotOf(when) : null;
    const moved = !!slot && (slot.startAt.getTime() !== s.startAt.getTime() || slot.endAt.getTime() !== s.endAt.getTime());
    // neue Person oder neue Zeit: Zusage gilt nicht mehr
    const state: ShiftState = !userId ? 'open' : reassigned || moved ? 'assigned' : (s.state as ShiftState);
    const [u] = await tx
      .update(projectShift)
      .set({ ...rest, ...(slot ?? {}), ...(eventId !== undefined ? { eventId: await checkEvent(tx, ctx, eventId) } : {}), userId, state, ...(reassigned || moved ? { responseNote: null } : {}), version: s.version + 1, updatedAt: new Date() })
      .where(eq(projectShift.id, id))
      .returning();
    const names = reassigned && userId ? await userNames(tx, [userId]) : null;
    await emitShift(tx, ctx, opId, u!, reassigned && userId ? 'shift-assigned' : undefined, names?.get(userId!) ?? undefined);
    if (reassigned || (moved && userId)) await notifyAssigned(tx, ctx, u!);
    return oneShift(tx, ctx, u!);
  });
}

/** Zusagen/absagen: nur die eingeteilte Person (auch Gast, auch mit „Ansehen“) */
export async function respondShift(ctx: ResourcesCtx, id: string, input: { opId: string; expectedVersion: number; answer: 'confirmed' | 'declined'; note?: string }) {
  const { opId, ...request } = input;
  return runOperation<ShiftDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'shift.respond', request: { id, ...request } }, 200, async (tx) => {
    const s = await lockShift(tx, ctx, id);
    if (s.userId !== ctx.actor.id) throw forbidden('Zu- oder absagen kann nur, wer eingeteilt ist.');
    if (s.version !== input.expectedVersion) throw versionConflict(await oneShift(tx, ctx, s));
    const [u] = await tx
      .update(projectShift)
      .set({ state: input.answer, responseNote: input.note?.trim() || null, version: s.version + 1, updatedAt: new Date() })
      .where(eq(projectShift.id, id))
      .returning();
    await emitShift(tx, ctx, opId, u!, input.answer === 'confirmed' ? 'shift-confirmed' : 'shift-declined');
    return oneShift(tx, ctx, u!);
  });
}

export async function removeShift(ctx: ResourcesCtx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'shift.remove', request: { id } }, 200, async (tx) => {
    requirePlanner(ctx);
    const s = await lockShift(tx, ctx, id);
    await dropLinks(tx, 'shift', id);
    await tx.delete(projectShift).where(eq(projectShift.id, id));
    await emitShift(tx, ctx, opId, s);
    return { id };
  });
}

export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(projectResource)
    .set({ areaId: to, version: sql`${projectResource.version} + 1` })
    .where(and(eq(projectResource.projectId, projectId), eq(projectResource.areaId, from)));
  await tx
    .update(projectShift)
    .set({ areaId: to, version: sql`${projectShift.version} + 1` })
    .where(and(eq(projectShift.projectId, projectId), eq(projectShift.areaId, from)));
}


/* ---------- Buchungsfolgen eines Termins (ADR 0089) ---------- */

type EventTimes = { startDay: string | null; startAt: Date | null; timeZone: string };
export interface LinkedMove {
  kind: 'booking' | 'shift';
  id: string;
  title: string;
  from: string;
  to: string;
  /** bestätigte Buchung passt am neuen Ort nicht – Konfliktmeldung */
  conflict: string | null;
  kept?: boolean;
}

/** Neuer Zeitpunkt eines verknüpften Eintrags: mit Uhrzeit um dieselbe Dauer, ganztägig um dieselben Kalendertage */
function shifted(at: Date, zone: string, before: EventTimes, after: EventTimes): Date | null {
  if (!after.startDay || !before.startDay) return null;
  if (before.startAt && after.startAt) return new Date(at.getTime() + (after.startAt.getTime() - before.startAt.getTime()));
  const days = Math.round((Date.parse(`${after.startDay}T12:00:00Z`) - Date.parse(`${before.startDay}T12:00:00Z`)) / 86400000);
  const z = utcToZoned(at, zone);
  const d = new Date(Date.parse(`${z.day}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const r = zonedToUtc(d, z.time, zone);
  return r.kind === 'ok' ? r.at : r.kind === 'ambiguous' ? r.earlier : new Date(at.getTime() + days * 86400000);
}

/**
 * Buchungen und Einsätze eines Termins mitverschieben (gleiche Dauer). Bestätigte Buchungen werden unter Sperre der
 * Ressource neu geprüft – ein Konflikt bricht die ganze Änderung ab (gemeinsam bestätigen, nichts halb verschoben).
 * Zugesagte Einsätze brauchen danach eine neue Zusage; die Person bekommt einen Hinweis. `dryRun`: nur berechnen.
 */
export async function moveLinked(tx: Tx, ctx: ProjectCtx & { access?: Access }, opId: string, eventId: string, before: EventTimes, after: EventTimes, dryRun = false, keep: ReadonlySet<string> = new Set()): Promise<LinkedMove[]> {
  const out: LinkedMove[] = [];
  if (!after.startDay || !before.startDay) return out;
  if (!plans(ctx)) {
    if (dryRun) return out;
    throw forbidden('Buchungen und Einsätze mitverschieben dürfen Leitung und Mitglieder mit „Bearbeiten“.');
  }
  const rows = await tx
    .select({ b: resourceBooking, r: projectResource })
    .from(resourceBooking)
    .innerJoin(projectResource, eq(projectResource.id, resourceBooking.resourceId))
    .where(and(eq(resourceBooking.eventId, eventId), ne(resourceBooking.state, 'cancelled')))
    .orderBy(asc(resourceBooking.startAt));
  for (const { b } of rows) {
    const s = shifted(b.startAt, b.timeZone, before, after)!;
    const e = new Date(s.getTime() + (b.endAt.getTime() - b.startAt.getTime()));
    if (s.getTime() === b.startAt.getTime()) continue;
    const [r] = await tx.select().from(projectResource).where(eq(projectResource.id, b.resourceId)).for('update');
    let conflict: string | null = null;
    if (b.state === 'confirmed')
      try {
        await assertFree(tx, r!, s, e, b.quantity, b.id);
      } catch (x) {
        conflict = x instanceof Error ? x.message : 'Konflikt';
      }
    const kept = keep.has(b.id);
    out.push({ kind: 'booking', id: b.id, title: ctxSees(ctx, r!.areaId) ? r!.name : 'Ressource in einem anderen Bereich', from: span(b.startAt, b.endAt, b.timeZone), to: span(s, e, b.timeZone), conflict, ...(kept ? { kept } : {}) });
    // B1.4: bewusst offen gelassen – bleibt am alten Zeitpunkt, kein Abbruch, später als `linkedOff` sichtbar
    if (dryRun || kept) continue;
    if (conflict) throw new AppError(422, 'resource_conflict', `Buchung „${r!.name}“ lässt sich nicht mitverschieben: ${conflict}`, { fieldErrors: { linked: ['belegt'] } });
    await tx.update(resourceBooking).set({ startAt: s, endAt: e, version: b.version + 1, updatedAt: new Date() }).where(eq(resourceBooking.id, b.id));
    await emitResource(tx, ctx as ResourcesCtx, opId, r!);
  }
  const shifts = await tx.select().from(projectShift).where(eq(projectShift.eventId, eventId)).orderBy(asc(projectShift.startAt));
  for (const sh of shifts) {
    const s = shifted(sh.startAt, sh.timeZone, before, after)!;
    if (s.getTime() === sh.startAt.getTime()) continue;
    const e = new Date(s.getTime() + (sh.endAt.getTime() - sh.startAt.getTime()));
    const kept = keep.has(sh.id);
    out.push({ kind: 'shift', id: sh.id, title: ctxSees(ctx, sh.areaId) ? sh.title : 'Einsatz in einem anderen Bereich', from: span(sh.startAt, sh.endAt, sh.timeZone), to: span(s, e, sh.timeZone), conflict: null, ...(kept ? { kept } : {}) });
    if (dryRun || kept) continue;
    const state: ShiftState = sh.state === 'confirmed' ? 'assigned' : (sh.state as ShiftState);
    const [u] = await tx.update(projectShift).set({ startAt: s, endAt: e, state, responseNote: sh.state === 'confirmed' ? null : sh.responseNote, version: sh.version + 1, updatedAt: new Date() }).where(eq(projectShift.id, sh.id)).returning();
    await emitShift(tx, ctx, opId, u!);
    if (u!.userId) await notifyAssigned(tx, ctx as ResourcesCtx, u!);
  }
  return out;
}

/**
 * B1-B: Buchungen und Einsätze eines Termins, die nicht in seine Tage fallen (offene Umplanung). Aus den Daten
 * berechnet (Ortszeit der Buchung), nie gespeichert. Nur für Planende; sonst `undefined`.
 */
export async function linkedOutside(ctx: ProjectCtx & { access?: Access }, eventId: string, startDay: string | null, endDay: string | null): Promise<number | undefined> {
  if (!plans(ctx) || !startDay) return undefined;
  const end = endDay ?? startDay;
  // Tage stammen aus der Datenbank (YYYY-MM-DD); für sql.raw trotzdem streng prüfen
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return undefined;
  const outside = (col: 'resource_booking' | 'project_shift') =>
    sql.raw(`(("${col}"."start_at" at time zone "${col}"."time_zone")::date < '${startDay}'::date or ("${col}"."start_at" at time zone "${col}"."time_zone")::date > '${end}'::date)`);
  const [b] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(resourceBooking)
    .where(and(eq(resourceBooking.eventId, eventId), ne(resourceBooking.state, 'cancelled'), outside('resource_booking')));
  const [s] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(projectShift)
    .where(and(eq(projectShift.eventId, eventId), outside('project_shift')));
  return (b?.n ?? 0) + (s?.n ?? 0);
}

/* ---------- Ressourcen der Arbeitsgruppe (ADR 0096) ---------- */

/**
 * Gemeinsame Ressourcen (Räume, Fahrzeuge, Technik), die mehrere Projekte buchen: anlegen und ändern nur die
 * Administration der Arbeitsgruppe; gebucht wird im Projekt (Planungsrecht dort), geprüft unter derselben Sperre wie
 * projekteigene Ressourcen. Die Administration sieht nur Zahlen, nie Projekte oder Anlässe der Buchungen.
 */
export async function listShared(workspaceId: string): Promise<SharedResourceDto[]> {
  const rows = await db.select().from(projectResource).where(and(isNull(projectResource.projectId), eq(projectResource.workspaceId, workspaceId))).orderBy(asc(projectResource.archived), asc(projectResource.name));
  const counts = rows.length
    ? await db
        .select({ id: resourceBooking.resourceId, n: sql<number>`count(*)::int` })
        .from(resourceBooking)
        .where(and(inArray(resourceBooking.resourceId, rows.map((r) => r.id)), eq(resourceBooking.state, 'confirmed'), gt(resourceBooking.endAt, new Date())))
        .groupBy(resourceBooking.resourceId)
    : [];
  return rows.map((r) => ({ ...resourceDto(r), upcoming: counts.find((c) => c.id === r.id)?.n ?? 0 }));
}

export async function createShared(actorId: string, workspaceId: string, input: { opId: string; id: string; name: string; kind: ResourceKind; units: number; bufferMinutes: number; note?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<SharedResourceDto>({ scope: workspaceId, actorId, opId, kind: 'resource.shared.create', request }, 201, async (tx) => {
    const [dup] = await tx.select({ id: projectResource.id }).from(projectResource).where(eq(projectResource.id, input.id));
    if (dup) throw idTaken();
    const [r] = await tx
      .insert(projectResource)
      .values({ id: input.id, workspaceId, projectId: null, areaId: null, name: input.name, kind: input.kind, units: input.units, bufferMinutes: input.bufferMinutes, note: input.note ?? null, createdBy: actorId })
      .returning();
    return { ...resourceDto(r!), upcoming: 0 };
  });
}

export async function updateShared(actorId: string, workspaceId: string, id: string, input: { opId: string; expectedVersion: number; patch: Partial<{ name: string; kind: ResourceKind; units: number; bufferMinutes: number; note: string | null; archived: boolean }> }) {
  const { opId, ...request } = input;
  return runOperation<SharedResourceDto>({ scope: workspaceId, actorId, opId, kind: 'resource.shared.update', request: { id, ...request } }, 200, async (tx) => {
    const [r] = await tx.select().from(projectResource).where(and(eq(projectResource.id, id), isNull(projectResource.projectId), eq(projectResource.workspaceId, workspaceId))).for('update');
    if (!r) throw notFound('Diese Ressource gibt es nicht (mehr).');
    if (r.version !== input.expectedVersion) throw versionConflict({ ...resourceDto(r), upcoming: 0 });
    const next = { ...r, ...input.patch };
    if ((input.patch.units !== undefined && input.patch.units < r.units) || (input.patch.bufferMinutes !== undefined && input.patch.bufferMinutes > r.bufferMinutes)) {
      // kommende Buchungen aller Projekte müssen weiter passen (Meldung nennt nur Zeiten)
      const future = await tx.select().from(resourceBooking).where(and(eq(resourceBooking.resourceId, id), eq(resourceBooking.state, 'confirmed'), gt(resourceBooking.endAt, new Date())));
      for (const b of future) await assertFree(tx, { ...next, archived: false }, b.startAt, b.endAt, b.quantity, b.id);
    }
    const [u] = await tx
      .update(projectResource)
      .set({ ...input.patch, version: r.version + 1, updatedAt: new Date() })
      .where(eq(projectResource.id, id))
      .returning();
    return { ...resourceDto(u!), upcoming: 0 };
  });
}
