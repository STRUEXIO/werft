import { clearEventValues } from '../fields/events.js';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AttendeeResponse, EventAgendaItem, EventAnchorRule, EventAttendeeDto, EventSeries, EventWhen, ProjectEventDto, TaskDto } from '@werft/contracts';
import { addDays, daysBetween, fromAnchor, monthlyOptions, seriesDays, utcToZoned, zonedToUtc } from '@werft/domain';
import { config } from '../../app/config.js';
import { AppError, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, areaCondition, areaOf, ctxSees, emitAccessChanged, retagEvents, seesTool, type Access } from '../access/service.js';
import { notify } from '../notifications/service.js';
import { calendarOf } from '../workspaces/calendar.js';
import { addLinkTx } from '../links/service.js';
import { linkedOutside, moveLinked, releaseForEvent } from '../resources/service.js';
import { boundDue, insertTask, shiftBoundTasks, type BoundShift, type ProjectCtx } from '../tasks/service.js';

/**
 * Termine & Ablauf, Stufe 1 (W3, ADR 0072). Ein Termin ist ein eigener Inhalt, keine Aufgabe: Vorbereitung entsteht
 * als Aufgabe mit Herkunft. Zeit nur über `resolveWhen` (Ortszeit + Zone → Zeitpunkt; Zeitumstellung fragt nach).
 * Schreiben: Leitung und Mitglieder ohne Einschränkung (nie Gäste); Lesen nach Bereich.
 */
type Q = Tx | typeof db;
export type ScheduleCtx = ProjectCtx & { role: string; access: Access };
const { projectEvent, task, eventAttendee } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
type Row = typeof projectEvent.$inferSelect;

export const defaultZone = () => config.timeZone || 'Europe/Berlin';

export function eventDto(r: Row, seats: ProjectEventDto['seats'] = { confirmed: 0, requested: 0, waitlist: 0 }, attendees: EventAttendeeDto[] = []): ProjectEventDto {
  const timed = !r.allDay && r.startAt && r.endAt;
  const s = timed ? utcToZoned(r.startAt!, r.timeZone) : null;
  const e = timed ? utcToZoned(r.endAt!, r.timeZone) : null;
  return {
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    title: r.title,
    state: r.cancelledAt ? 'cancelled' : r.completedAt ? 'completed' : r.startDay ? 'scheduled' : 'draft',
    allDay: r.allDay,
    startDay: r.startDay,
    endDay: r.endDay,
    startTime: s?.time ?? null,
    endTime: e?.time ?? null,
    startAt: r.startAt?.toISOString() ?? null,
    endAt: r.endAt?.toISOString() ?? null,
    timeZone: r.timeZone,
    location: r.location,
    onlineUrl: r.onlineUrl ?? null,
    notes: r.notes,
    responsibleIds: r.responsibleIds,
    agenda: r.agenda ?? [],
    capacity: r.capacity ?? null,
    seats,
    series: r.seriesId && r.seriesIndex && r.seriesCount && r.seriesRule ? { id: r.seriesId, index: r.seriesIndex, count: r.seriesCount, rule: r.seriesRule } : null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    cancelReason: r.cancelReason,
    completedAt: r.completedAt?.toISOString() ?? null,
    completedBy: r.completedBy,
    attendees,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

/** Zeitangabe → Spalten. Zeitumstellung: nicht vorhandene Uhrzeit = 422, doppelte ohne `pick` = 422 mit Auswahl */
export function resolveWhen(when: EventWhen | null | undefined, fallbackZone = defaultZone()) {
  if (!when) return { allDay: true, startDay: null, endDay: null, startAt: null, endAt: null, timeZone: fallbackZone };
  if (when.allDay) {
    const endDay = when.endDay ?? when.startDay;
    if (endDay < when.startDay) throw unprocessable('Das Ende liegt vor dem Beginn.', { endDay: ['vor dem Beginn'] });
    return { allDay: true, startDay: when.startDay, endDay, startAt: null, endAt: null, timeZone: fallbackZone };
  }
  const zone = when.timeZone ?? fallbackZone;
  const at = (day: string, time: string, field: string) => {
    const r = zonedToUtc(day, time, zone);
    if (r.kind === 'ok') return r.at;
    if (r.kind === 'gap') throw new AppError(422, 'time_gap', `${time} Uhr gibt es am ${day} nicht (Zeitumstellung). Bitte eine andere Uhrzeit wählen.`, { fieldErrors: { [field]: ['Zeitumstellung'] } });
    if (!when.pick) throw new AppError(422, 'time_ambiguous', `${time} Uhr gibt es am ${day} zweimal (Zeitumstellung). Bitte „vor“ oder „nach“ der Umstellung wählen.`, { fieldErrors: { [field]: ['doppelt'] } });
    return when.pick === 'earlier' ? r.earlier : r.later;
  };
  const endDay = when.endDay ?? when.startDay;
  const startAt = at(when.startDay, when.startTime, 'startTime');
  const endAt = at(endDay, when.endTime, 'endTime');
  if (endAt <= startAt) throw unprocessable('Das Ende liegt nicht nach dem Beginn.', { endTime: ['vor dem Beginn'] });
  return { allDay: false, startDay: when.startDay, endDay, startAt, endAt, timeZone: zone };
}

async function checkArea(tx: Tx, ctx: ScheduleCtx, areaId: string | null | undefined) {
  if (!areaId) { if (!ctxSees(ctx, null)) throw unprocessable('Diesen Bereich gibt es nicht mehr.'); return null; }
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

async function checkPeople(tx: Tx, ctx: ScheduleCtx, ids: string[] | undefined) {
  if (!ids?.length) return [];
  const unique = [...new Set(ids)];
  const rows = await tx.select({ id: schema.projectMember.userId }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), inArray(schema.projectMember.userId, unique)));
  if (rows.length !== unique.length) throw unprocessable('Verantwortlich können nur Personen im Projekt sein.', { responsibleIds: ['kein Mitglied'] });
  return unique;
}

async function lockEvent(tx: Tx, ctx: ScheduleCtx, id: string) {
  const [row] = await tx.select().from(projectEvent).where(and(eq(projectEvent.id, id), eq(projectEvent.projectId, ctx.projectId))).for('update');
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Diesen Termin gibt es nicht mehr.');
  return row;
}

async function emitChanged(tx: Tx, ctx: ScheduleCtx, opId: string, row: Row, action?: string) {
  await emitEvent(tx, {
    scope: scopeOf(ctx.projectId),
    workspaceId: ctx.workspaceId,
    type: 'event.changed',
    actorId: ctx.actor.id,
    opId,
    entityId: row.id,
    payload: eventDto(row),
    area: row.areaId,
    ...(action ? { meta: { action, title: row.title } } : {}),
  });
}

export async function list(projectId: string, access: Access): Promise<ProjectEventDto[]> {
  const rows = await db
    .select()
    .from(projectEvent)
    .where(and(eq(projectEvent.projectId, projectId), areaCondition(access, projectEvent.areaId)))
    .orderBy(sql`${projectEvent.startDay} asc nulls last`, asc(projectEvent.startAt), asc(projectEvent.createdAt))
    .limit(1000);
  const seats = await seatsOf(rows.map((r) => r.id));
  const att = await attendeesOf(db, projectId, rows.map((r) => r.id));
  return rows.map((r) => eventDto(r, seats.get(r.id), att.get(r.id)));
}

/** ADR 0101: Beteiligte je Termin – nur aktuelle Projektmitglieder (wer das Projekt verlässt, fällt heraus) */
export async function attendeesOf(q: Q, projectId: string, ids: string[]) {
  const m = new Map<string, EventAttendeeDto[]>();
  if (!ids.length) return m;
  const rows = await q
    .select({ eventId: eventAttendee.eventId, userId: eventAttendee.userId, role: eventAttendee.role, response: eventAttendee.response, respondedAt: eventAttendee.respondedAt })
    .from(eventAttendee)
    .innerJoin(schema.projectMember, and(eq(schema.projectMember.projectId, eventAttendee.projectId), eq(schema.projectMember.userId, eventAttendee.userId)))
    .where(and(eq(eventAttendee.projectId, projectId), inArray(eventAttendee.eventId, ids)))
    .orderBy(asc(eventAttendee.createdAt));
  for (const r of rows) m.set(r.eventId, [...(m.get(r.eventId) ?? []), { userId: r.userId, role: r.role, response: r.response, respondedAt: r.respondedAt?.toISOString() ?? null }]);
  return m;
}

async function fullDto(q: Q, row: Row) {
  return eventDto(row, (await seatsOf([row.id])).get(row.id), (await attendeesOf(q, row.projectId, [row.id])).get(row.id));
}

/** ADR 0080: Belegung je Termin – nur Zahlen (für alle, die den Termin sehen) */
export async function seatsOf(ids: string[]) {
  const m = new Map<string, ProjectEventDto['seats']>();
  if (!ids.length) return m;
  const rows = await db
    .select({ eventId: schema.eventRegistration.eventId, state: schema.eventRegistration.state, n: sql<number>`count(*)::int` })
    .from(schema.eventRegistration)
    .where(inArray(schema.eventRegistration.eventId, ids))
    .groupBy(schema.eventRegistration.eventId, schema.eventRegistration.state);
  for (const r of rows) {
    const s = m.get(r.eventId) ?? { confirmed: 0, requested: 0, waitlist: 0 };
    if (r.state !== 'cancelled') s[r.state] = r.n;
    m.set(r.eventId, s);
  }
  return m;
}

export async function detail(ctx: ScheduleCtx, id: string): Promise<ProjectEventDto> {
  const [row] = await db.select().from(projectEvent).where(and(eq(projectEvent.id, id), eq(projectEvent.projectId, ctx.projectId)));
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Diesen Termin gibt es nicht mehr.');
  const dto = await fullDto(db, row);
  const off = dto.state === 'cancelled' ? undefined : await linkedOutside(ctx, row.id, dto.startDay, dto.endDay);
  return off === undefined ? dto : { ...dto, linkedOff: off };
}

export async function create(ctx: ScheduleCtx, input: { opId: string; id: string; title: string; areaId?: string | null; when?: EventWhen | null; location?: string | null; onlineUrl?: string | null; notes?: string | null; responsibleIds?: string[]; series?: EventSeries }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: projectEvent.id }).from(projectEvent).where(eq(projectEvent.id, input.id));
    if (dup) throw idTaken();
    if (input.series) return createSeries(tx, ctx, opId, { ...input, series: input.series }, areaId);
    return insertEventTx(tx, ctx, opId, input, areaId);
  });
}

/** ADR 0307: a single event inside a running operation (e.g. the result of a date poll); area already checked */
export async function insertEventTx(tx: Tx, ctx: ScheduleCtx, opId: string, input: { id: string; title: string; when?: EventWhen | null; location?: string | null; onlineUrl?: string | null; notes?: string | null; responsibleIds?: string[] }, areaId: string | null) {
  {
    const [row] = await tx
      .insert(projectEvent)
      .values({
        id: input.id,
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        areaId,
        title: input.title,
        ...resolveWhen(input.when, (await calendarOf(ctx.workspaceId)).zone),
        location: input.location ?? null,
        onlineUrl: input.onlineUrl ?? null,
        notes: input.notes ?? null,
        responsibleIds: await checkPeople(tx, ctx, input.responsibleIds),
        createdBy: ctx.actor.id,
      })
      .returning();
    await emitChanged(tx, ctx, opId, row!, 'event-created');
    return eventDto(row!);
  }
}

export async function update(ctx: ScheduleCtx, id: string, input: { opId: string; expectedVersion: number; patch: { title?: string; when?: EventWhen | null; location?: string | null; onlineUrl?: string | null; notes?: string | null; responsibleIds?: string[]; agenda?: EventAgendaItem[]; capacity?: number | null }; scope?: 'one' | 'following'; linked?: 'move' | 'keep'; keepLinked?: string[] }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(eventDto(row));
    const p = input.patch;
    if (input.scope === 'following' && row.seriesId) return updateFollowing(tx, ctx, opId, row, p, input.linked === 'move', new Set(input.keepLinked ?? []));
    // Zeit entfernen (`when: null`) macht einen geplanten Termin wieder zum Entwurf; abgesagte bleiben abgesagt
    if (p.when === null && row.cancelledAt) throw unprocessable('Ein abgesagter Termin behält seine Zeit – nimm zuerst die Absage zurück.');
    const next: Partial<typeof projectEvent.$inferInsert> = { version: row.version + 1, updatedAt: new Date() };
    if (p.title !== undefined) next.title = p.title;
    if (p.when !== undefined) Object.assign(next, resolveWhen(p.when, (await calendarOf(ctx.workspaceId)).zone));
    if (p.location !== undefined) next.location = p.location;
    if (p.onlineUrl !== undefined) next.onlineUrl = p.onlineUrl;
    if (p.notes !== undefined) next.notes = p.notes;
    if (p.responsibleIds !== undefined) next.responsibleIds = await checkPeople(tx, ctx, p.responsibleIds);
    if (p.capacity !== undefined) {
      // nie unter die bestätigten Plätze (keine Überbuchung durch nachträgliches Verkleinern)
      const confirmed = (await seatsOf([row.id])).get(row.id)?.confirmed ?? 0;
      if (p.capacity !== null && p.capacity < confirmed) throw unprocessable(`Es sind schon ${confirmed} Plätze bestätigt.`, { capacity: ['zu klein'] });
      next.capacity = p.capacity;
    }
    if (p.agenda !== undefined) {
      if (new Set(p.agenda.map((x) => x.id)).size !== p.agenda.length) throw unprocessable('Programmpunkte doppelt.', { agenda: ['doppelt'] });
      next.agenda = p.agenda;
    }
    const [u] = await tx.update(projectEvent).set(next).where(eq(projectEvent.id, id)).returning();
    const moved = p.when !== undefined && (row.startDay !== u!.startDay || row.startAt?.getTime() !== u!.startAt?.getTime());
    await emitChanged(tx, ctx, opId, u!, moved ? 'event-moved' : 'event-updated');
    // ADR 0089: Buchungsfolgen nur auf ausdrücklichen Wunsch – dann gemeinsam (Konflikt bricht alles ab)
    if (moved && input.linked === 'move') await moveLinked(tx, ctx, opId, row.id, row, u!, false, new Set(input.keepLinked ?? []));
    // ADR 0114: gebundene Aufgaben wandern immer mit (dafür sind sie gebunden; die Vorschau zeigt sie vorher)
    if (moved && u!.startDay !== row.startDay) await shiftBoundTasks(tx, ctx, opId, row.id, u!.startDay);
    if (p.when !== undefined && (u!.startDay !== row.startDay || u!.endDay !== row.endDay)) await shiftEventPlans(tx, row.id, row.startDay, u!);
    return eventDto(u!);
  });
}

/** Absagen (bleibt sichtbar und im Kalender-Abo als abgesagt) oder Absage zurücknehmen */
export async function cancel(ctx: ScheduleCtx, id: string, input: { opId: string; reason?: string | null; cancelled: boolean; scope?: 'one' | 'following' }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.cancel', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    if (input.cancelled && !row.startDay) throw unprocessable('Ein Entwurf ohne Zeit wird nicht abgesagt – lösche ihn stattdessen.');
    if (input.cancelled && row.completedAt) throw unprocessable('Der Termin ist als durchgeführt festgehalten – nimm das zuerst zurück.');
    if (input.scope === 'following' && row.seriesId) {
      // dieser und alle folgenden Termine der Serie (bereits abgesagte bleiben, wie sie sind)
      const rows = await following(tx, row, input.cancelled);
      let first: Row | undefined;
      for (const o of rows) {
        const [u] = await tx
          .update(projectEvent)
          .set(input.cancelled ? { cancelledAt: new Date(), cancelReason: input.reason ?? null, version: o.version + 1, updatedAt: new Date() } : { cancelledAt: null, cancelReason: null, version: o.version + 1, updatedAt: new Date() })
          .where(eq(projectEvent.id, o.id))
          .returning();
        await emitChanged(tx, ctx, opId, u!, o.id === row.id ? (input.cancelled ? 'event-cancelled' : 'event-restored') : undefined);
        if (o.id === row.id) first = u;
        if (input.cancelled) await releaseForEvent(tx, ctx, opId, o.id, o.title);
      }
      return eventDto(first ?? row);
    }
    const [u] = await tx
      .update(projectEvent)
      .set(input.cancelled ? { cancelledAt: row.cancelledAt ?? new Date(), cancelReason: input.reason ?? null, version: row.version + 1, updatedAt: new Date() } : { cancelledAt: null, cancelReason: null, version: row.version + 1, updatedAt: new Date() })
      .where(eq(projectEvent.id, id))
      .returning();
    await emitChanged(tx, ctx, opId, u!, input.cancelled ? 'event-cancelled' : 'event-restored');
    // ADR 0083: Absage gibt Ressourcen nachvollziehbar frei (Rücknahme bucht nicht still neu)
    if (input.cancelled && !row.cancelledAt) await releaseForEvent(tx, ctx, opId, id, row.title);
    return eventDto(u!);
  });
}

/* ---------- Serien (ADR 0079) ---------- */

/**
 * Serie anlegen: jeder Termin ein eigener Datensatz (eigene Absage, eigener Ablauf, eigene Verknüpfungen). Gibt es die
 * Uhrzeit an einem Tag nicht (Zeitumstellung), entfällt dieser Tag und wird genannt; doppelte Uhrzeit = frühere,
 * wenn nichts gewählt ist. Am ersten Tag gilt dieselbe Rückfrage wie bei einem einzelnen Termin.
 */
async function createSeries(tx: Tx, ctx: ScheduleCtx, opId: string, input: { id: string; title: string; when?: EventWhen | null; location?: string | null; onlineUrl?: string | null; notes?: string | null; responsibleIds?: string[]; series: EventSeries }, areaId: string | null) {
  if (!input.when) throw unprocessable('Eine Serie braucht einen ersten Termin mit Datum.', { when: ['fehlt'] });
  const w = input.when;
  const zone = (await calendarOf(ctx.workspaceId)).zone;
  resolveWhen(w, zone); // erster Tag: Rückfrage wie bei einem einzelnen Termin
  const span = w.endDay ? daysBetween(w.startDay, w.endDay) : 0;
  // ADR 0240: Wochentag im Monat nur, wenn der erste Tag dazu passt (2. Mittwoch, letzter Freitag …)
  if (input.series.unit === 'month' && input.series.by && !monthlyOptions(w.startDay).includes(input.series.by))
    throw unprocessable(input.series.by === 'nth' ? 'Der erste Termin liegt in der fünften Woche – wähle „letzter“ oder „gleicher Tag“.' : 'Der erste Termin ist nicht der letzte dieses Wochentags im Monat.', { series: ['by'] });
  const days = seriesDays(w.startDay, input.series);
  const responsibleIds = await checkPeople(tx, ctx, input.responsibleIds);
  const skipped: string[] = [];
  const values: (typeof projectEvent.$inferInsert)[] = [];
  for (const d of days) {
    const one: EventWhen = w.allDay ? { ...w, startDay: d, endDay: addDays(d, span) } : { ...w, startDay: d, endDay: addDays(d, span), pick: w.pick ?? 'earlier' };
    let cols: ReturnType<typeof resolveWhen>;
    try {
      cols = resolveWhen(one, zone);
    } catch (e) {
      if (e instanceof AppError && e.code === 'time_gap') {
        skipped.push(d);
        continue;
      }
      throw e;
    }
    values.push({ id: values.length === 0 ? input.id : randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, title: input.title, ...cols, location: input.location ?? null, onlineUrl: input.onlineUrl ?? null, notes: input.notes ?? null, responsibleIds, createdBy: ctx.actor.id, seriesId: input.id, seriesRule: input.series });
  }
  const rows = await tx
    .insert(projectEvent)
    .values(values.map((v, i) => ({ ...v, seriesIndex: i + 1, seriesCount: values.length })))
    .returning();
  rows.sort((a, b) => (a.seriesIndex ?? 0) - (b.seriesIndex ?? 0));
  for (const [i, r] of rows.entries()) await emitChanged(tx, ctx, opId, r, i === 0 ? 'event-created' : undefined);
  return { ...eventDto(rows[0]!), skipped };
}

/** Dieser und alle folgenden Termine derselben Serie (gesperrt, in Reihenfolge) */
async function following(tx: Tx, row: Row, includeCancelled = false) {
  const rows = await tx
    .select()
    .from(projectEvent)
    .where(and(eq(projectEvent.seriesId, row.seriesId!), eq(projectEvent.projectId, row.projectId), sql`${projectEvent.seriesIndex} >= ${row.seriesIndex ?? 0}`))
    .orderBy(asc(projectEvent.seriesIndex))
    .for('update');
  return rows.filter((o) => o.id === row.id || includeCancelled || !o.cancelledAt);
}

/**
 * „Dieser und alle folgenden“: Angaben übernehmen; eine neue Zeit verschiebt alle um denselben Abstand in Tagen und
 * setzt die Uhrzeit. Gibt es eine Uhrzeit an einem der Tage nicht, wird nichts geändert (verständlicher Fehler).
 */
async function updateFollowing(tx: Tx, ctx: ScheduleCtx, opId: string, row: Row, p: { title?: string; when?: EventWhen | null; location?: string | null; onlineUrl?: string | null; notes?: string | null; responsibleIds?: string[]; agenda?: EventAgendaItem[]; capacity?: number | null }, moveAlong = false, keep: ReadonlySet<string> = new Set()) {
  if (p.when === null) throw unprocessable('Eine Serie behält ihre Zeiten – entferne die Zeit nur an einem einzelnen Termin.');
  const rows = await following(tx, row);
  const responsibleIds = p.responsibleIds !== undefined ? await checkPeople(tx, ctx, p.responsibleIds) : undefined;
  const delta = p.when && row.startDay ? daysBetween(row.startDay, p.when.startDay) : 0;
  const span = p.when?.endDay ? daysBetween(p.when.startDay, p.when.endDay) : 0;
  let first: Row | undefined;
  for (const o of rows) {
    const next: Partial<typeof projectEvent.$inferInsert> = { version: o.version + 1, updatedAt: new Date() };
    if (p.title !== undefined) next.title = p.title;
    if (p.location !== undefined) next.location = p.location;
    if (p.onlineUrl !== undefined) next.onlineUrl = p.onlineUrl;
    if (p.notes !== undefined) next.notes = p.notes;
    if (responsibleIds !== undefined) next.responsibleIds = responsibleIds;
    if (p.agenda !== undefined) next.agenda = p.agenda;
    if (p.capacity !== undefined) {
      const confirmed = (await seatsOf([o.id])).get(o.id)?.confirmed ?? 0;
      if (p.capacity !== null && p.capacity < confirmed) throw unprocessable(`Am ${o.startDay} sind schon ${confirmed} Plätze bestätigt.`, { capacity: ['zu klein'] });
      next.capacity = p.capacity;
    }
    if (p.when && o.startDay) {
      const d = addDays(o.startDay, delta);
      Object.assign(next, resolveWhen(p.when.allDay ? { ...p.when, startDay: d, endDay: addDays(d, span) } : { ...p.when, startDay: d, endDay: addDays(d, span), pick: p.when.pick ?? 'earlier' }, (await calendarOf(ctx.workspaceId)).zone));
    }
    const [u] = await tx.update(projectEvent).set(next).where(eq(projectEvent.id, o.id)).returning();
    await emitChanged(tx, ctx, opId, u!, o.id === row.id ? (p.when ? 'event-moved' : 'event-updated') : undefined);
    if (moveAlong && p.when) await moveLinked(tx, ctx, opId, o.id, o, u!, false, keep);
    if (p.when && u!.startDay !== o.startDay) await shiftBoundTasks(tx, ctx, opId, o.id, u!.startDay);
    if (p.when && (u!.startDay !== o.startDay || u!.endDay !== o.endDay)) await shiftEventPlans(tx, o.id, o.startDay, u!);
    if (o.id === row.id) first = u;
  }
  return eventDto(first!);
}

/**
 * ADR 0089: Was würde mit verknüpften Buchungen und Einsätzen passieren, wenn der Termin (bzw. die folgenden der Serie)
 * so verschoben wird? Rechnet in einer Transaktion, die immer zurückgerollt wird – nichts wird geändert.
 */
export async function movePreview(ctx: ScheduleCtx, id: string, input: { when: EventWhen; scope: 'one' | 'following' }) {
  const ROLLBACK = new Error('preview');
  let result: { items: Awaited<ReturnType<typeof moveLinked>>; tasks: BoundShift[] } = { items: [], tasks: [] };
  try {
    await db.transaction(async (tx) => {
      const row = await lockEvent(tx, ctx, id);
      const rows = input.scope === 'following' && row.seriesId ? await following(tx, row) : [row];
      const delta = row.startDay ? daysBetween(row.startDay, input.when.startDay) : 0;
      const span = input.when.endDay ? daysBetween(input.when.startDay, input.when.endDay) : 0;
      for (const o of rows) {
        if (!o.startDay) continue;
        const d = o.id === row.id ? input.when.startDay : addDays(o.startDay, delta);
        const next = resolveWhen(input.when.allDay ? { ...input.when, startDay: d, endDay: addDays(d, span) } : { ...input.when, startDay: d, endDay: addDays(d, span), pick: input.when.pick ?? 'earlier' }, (await calendarOf(ctx.workspaceId)).zone);
        result.items.push(...(await moveLinked(tx, ctx, '', o.id, o, { startDay: next.startDay, startAt: next.startAt, timeZone: next.timeZone }, true)));
        if (next.startDay !== o.startDay) result.tasks.push(...(await shiftBoundTasks(tx, ctx, null, o.id, next.startDay, true)));
      }
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return result;
}

/** Nur Entwürfe lassen sich löschen – geplante Termine werden abgesagt (nachvollziehbar) */
export async function remove(ctx: ScheduleCtx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.remove', request: { id } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    if (row.startDay) throw unprocessable('Geplante Termine werden abgesagt, nicht gelöscht – so bleibt nachvollziehbar, was war.');
    await tx.delete(schema.contentLink).where(and(eq(schema.contentLink.projectId, ctx.projectId), sql`(${schema.contentLink.aKind} = 'event' and ${schema.contentLink.aId} = ${id}) or (${schema.contentLink.bKind} = 'event' and ${schema.contentLink.bId} = ${id})`));
    await tx.delete(projectEvent).where(eq(projectEvent.id, id));
    // ADR 0239: Terminfelder, die auf ihn zeigten, leeren
    await clearEventValues(tx, ctx.projectId, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'event.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId });
    return { id };
  });
}

export async function setArea(ctx: ScheduleCtx, id: string, input: { opId: string; areaId: string | null }) {
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'event.area', request: { id, areaId: input.areaId } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    const areaId = await checkArea(tx, ctx, input.areaId);
    await checkAreaParticipants(tx, ctx, [row], areaId);
    const [u] = await tx.update(projectEvent).set({ areaId, version: row.version + 1, updatedAt: new Date() }).where(eq(projectEvent.id, id)).returning();
    await emitChanged(tx, ctx, input.opId, u!);
    await retagEvents(tx, ctx.projectId, [id], areaId, true);
    await emitAccessChanged(tx, ctx, input.opId);
    return eventDto(u!);
  });
}

/** Vorbereitung: Aufgabe mit Herkunft „Entstanden aus“ dem Termin, optional Frist n Tage vor Beginn */
export async function toTask(ctx: ScheduleCtx, id: string, input: { opId: string; title: string; listId?: string; daysBefore?: number; safeList?: boolean; bind?: boolean; unit?: 'days' | 'workdays' }) {
  const { opId, ...request } = input;
  return runOperation<TaskDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.task', request: { id, ...request } }, 201, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    // ADR 0114: „n Tage vor Beginn“ wandert mit dem Termin (Vorgabe), außer es wird ausdrücklich ein festes Datum gewählt
    const binding = input.daysBefore !== undefined && row.startDay && input.bind !== false ? { eventId: id, offset: -input.daysBefore, unit: input.unit ?? 'days' } : null;
    const dueDate = input.daysBefore !== undefined && row.startDay ? (binding ? boundDue(row.startDay, binding, (await calendarOf(ctx.workspaceId)).isHoliday) : addDays(row.startDay, -input.daysBefore)) : undefined;
    const t = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, ...(input.listId ? { listId: input.listId } : {}), ...(dueDate ? { dueDate } : {}), eventBinding: binding }, { areaId: row.areaId, createList: !!input.safeList });
    const [ta] = await tx.select({ areaId: task.areaId }).from(task).where(eq(task.id, t.id));
    await addLinkTx(tx, ctx, opId, { kind: 'event', id }, { kind: 'task', id: t.id }, [row.areaId, ta?.areaId ?? null], true, 'prep');
    return t;
  });
}

/** Bereich aufgelöst: Termine eine Ebene nach oben (in der Operation des Bereichs) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(projectEvent).set({ areaId: to, version: sql`${projectEvent.version} + 1` }).where(and(eq(projectEvent.projectId, projectId), eq(projectEvent.areaId, from)));
}

/** Für das Kalender-Abo: geplante und abgesagte Termine, die die Person sieht */
export async function feedEvents(q: Q, projectId: string, access: Access) {
  return q
    .select()
    .from(projectEvent)
    .where(and(eq(projectEvent.projectId, projectId), sql`${projectEvent.startDay} is not null`, areaCondition(access, projectEvent.areaId)))
    .orderBy(asc(projectEvent.startDay))
    .limit(2000);
}

/* ---------- Termine aus Vorlagen (ADR 0074) ---------- */

/** Zeitangabe aus einer Vorlagen-Regel: ohne Stichtag oder in der Vergangenheit → Entwurf (null) */
export function whenFromRule(rule: EventAnchorRule, anchors: Record<string, string | null | undefined>, today: string, isHoliday?: (day: string) => boolean): EventWhen | null {
  const at = (r: EventAnchorRule['start']) => (anchors[r.anchor] ? fromAnchor(anchors[r.anchor]!, r.offset, r.unit, isHoliday) : null);
  const startDay = at(rule.start);
  if (!startDay || startDay < today) return null;
  const end = rule.end ? at(rule.end) : null;
  const endDay = end && end >= startDay ? end : startDay;
  if (rule.startTime && rule.endTime) return { allDay: false, startDay, startTime: rule.startTime, endDay, endTime: rule.endTime, pick: 'earlier' };
  return { allDay: true, startDay, endDay };
}

/** Spalten aus einer Regel – fällt die Uhrzeit in eine Umstellungslücke, wird der Termin ganztägig */
export function columnsFromRule(rule: EventAnchorRule, anchors: Record<string, string | null | undefined>, today: string, isHoliday?: (day: string) => boolean, zone?: string) {
  const when = whenFromRule(rule, anchors, today, isHoliday);
  try {
    return resolveWhen(when, zone);
  } catch {
    return resolveWhen(when ? { allDay: true, startDay: when.startDay, endDay: when.endDay } : null, zone);
  }
}

/** Von Hand verändert? Tag oder (bei Uhrzeit) Ortszeit weicht von dem ab, was die Regel bisher ergab */
export function movedByHand(row: Row, rule: EventAnchorRule, oldAnchors: Record<string, string | null | undefined>, today: string, isHoliday?: (day: string) => boolean): boolean {
  const expected = whenFromRule(rule, oldAnchors, today, isHoliday);
  if (!expected) return !!row.startDay;
  if (row.startDay !== expected.startDay) return true;
  if ((row.endDay ?? row.startDay) !== expected.endDay) return true;
  if (!expected.allDay && row.startAt && utcToZoned(row.startAt, row.timeZone).time !== expected.startTime) return true;
  return false;
}

export async function rulesFor(q: Q, projectId: string, anchorKey: string) {
  const rows = await q.select().from(projectEvent).where(and(eq(projectEvent.projectId, projectId), sql`${projectEvent.anchorRule} is not null`, sql`${projectEvent.cancelledAt} is null`));
  return rows.filter((r) => r.anchorRule!.start.anchor === anchorKey || r.anchorRule!.end?.anchor === anchorKey);
}

/** Stichtag gesetzt: Termin nach Regel neu setzen (in der Operation des Stichtags) */
export async function applyRule(tx: Tx, ctx: { workspaceId: string; projectId: string; actor: { id: string } }, opId: string, row: Row, anchors: Record<string, string | null | undefined>, today: string) {
  const cal = await calendarOf(ctx.workspaceId);
  const [u] = await tx.update(projectEvent).set({ ...columnsFromRule(row.anchorRule!, anchors, today, cal.isHoliday, row.timeZone), version: row.version + 1, updatedAt: new Date() }).where(eq(projectEvent.id, row.id)).returning();
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'event.changed', actorId: ctx.actor.id, opId, entityId: u!.id, payload: eventDto(u!), area: u!.areaId, meta: { action: 'event-moved', title: u!.title } });
  // ADR 0118 (Nachtrag zu 0114): auch der Stichtag verschiebt Termine – gebundene Vorbereitungen wandern mit
  if (u!.startDay !== row.startDay) await shiftBoundTasks(tx, ctx as ProjectCtx, opId, row.id, u!.startDay);
  if (u!.startDay !== row.startDay || u!.endDay !== row.endDay) await shiftEventPlans(tx, row.id, row.startDay, u!);
}

/**
 * ADR 0353: run sheets and material lists of an event follow its day – by the same number of days, or onto the new
 * day when the event had none yet (template plans start on the day of installation).
 */
async function shiftEventPlans(tx: Tx, eventId: string, from: string | null, e: { startDay: string | null; endDay: string | null }) {
  const to = e.startDay;
  if (!to) return;
  const delta = from ? daysBetween(from, to) : null;
  const move = (d: string | null) => (d === null ? to : delta === null ? to : addDays(d, delta));
  for (const r of await tx.select({ id: schema.runSheet.id, day: schema.runSheet.day, dayFrom: schema.runSheet.dayFrom, dayOffset: schema.runSheet.dayOffset }).from(schema.runSheet).where(eq(schema.runSheet.eventId, eventId))) {
    // ADR 0354: plans with a day relative to the event land on that day again (first day + n, or the last day)
    const day = r.dayFrom === 'end' ? (e.endDay ?? to) : r.dayFrom === 'start' ? addDays(to, r.dayOffset) : move(r.day)!;
    if (day !== r.day) await tx.update(schema.runSheet).set({ day, updatedAt: new Date() }).where(eq(schema.runSheet.id, r.id));
  }
  for (const m of await tx.select({ id: schema.materialList.id, outDay: schema.materialList.outDay, backDay: schema.materialList.backDay }).from(schema.materialList).where(eq(schema.materialList.eventId, eventId)))
    await tx.update(schema.materialList).set({ outDay: move(m.outDay), backDay: move(m.backDay), updatedAt: new Date() }).where(eq(schema.materialList.id, m.id));
}

/* ---------- ADR 0101: Beteiligung und „durchgeführt“ ---------- */

/** Beteiligte setzen/entfernen: nur Projektmitglieder (keine Gäste), die den Termin sehen; Einladung als Hinweis */
export async function setAttendees(ctx: ScheduleCtx, id: string, input: { opId: string; set: { userId: string; role?: string | null }[]; remove: string[] }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.attendees', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    if (row.cancelledAt) throw unprocessable('Der Termin ist abgesagt.');
    const ids = [...new Set(input.set.map((x) => x.userId))];
    const members = ids.length
      ? await tx.select({ userId: schema.projectMember.userId, role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), inArray(schema.projectMember.userId, ids)))
      : [];
    const bad: string[] = [];
    for (const uid of ids) {
      const m = members.find((x) => x.userId === uid);
      if (!m || m.role === 'guest') bad.push(uid);
      else if (!(await accessFor(tx, ctx.projectId, uid, m.role)).sees(row.areaId)) bad.push(uid);
    }
    if (bad.length) throw unprocessable('Beteiligt sein können nur Mitglieder des Projekts, die den Termin sehen (keine Gäste).', { set: bad });
    const before = new Set((await tx.select({ userId: eventAttendee.userId }).from(eventAttendee).where(eq(eventAttendee.eventId, id))).map((r) => r.userId));
    for (const x of input.set) {
      await tx
        .insert(eventAttendee)
        .values({ eventId: id, projectId: ctx.projectId, userId: x.userId, role: x.role?.trim() || null, invitedBy: ctx.actor.id })
        .onConflictDoUpdate({ target: [eventAttendee.eventId, eventAttendee.userId], set: { role: x.role?.trim() || null } });
    }
    if (input.remove.length) await tx.delete(eventAttendee).where(and(eq(eventAttendee.eventId, id), inArray(eventAttendee.userId, input.remove)));
    const invited = ids.filter((u) => !before.has(u) && !input.remove.includes(u));
    if (invited.length && row.startDay && !row.completedAt)
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, eventId: id, kind: 'event', actorId: ctx.actor.id, title: row.title, excerpt: whenText(row), detail: { text: row.notes ?? '', facts: [['Wann', whenText(row) ?? ''], ['Ort', row.location ?? '']] }, userIds: invited });
    const [u] = await tx.update(projectEvent).set({ updatedAt: new Date(), version: row.version + 1 }).where(eq(projectEvent.id, id)).returning();
    await emitChanged(tx, ctx, opId, u!, invited.length ? 'event-invited' : undefined);
    return fullDto(tx, u!);
  });
}

/** Eigene Antwort: zusagen, vielleicht, absagen – nur wer beteiligt ist; nicht bei abgesagten/durchgeführten Terminen */
export async function respond(ctx: ScheduleCtx, id: string, input: { opId: string; response: Exclude<AttendeeResponse, 'open'> }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.respond', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    const [a] = await tx.select().from(eventAttendee).where(and(eq(eventAttendee.eventId, id), eq(eventAttendee.userId, ctx.actor.id)));
    if (!a) throw unprocessable('Du bist für diesen Termin nicht eingetragen.');
    if (row.cancelledAt || row.completedAt) throw unprocessable(row.cancelledAt ? 'Der Termin ist abgesagt.' : 'Der Termin ist schon durchgeführt.');
    await tx.update(eventAttendee).set({ response: input.response, respondedAt: new Date() }).where(and(eq(eventAttendee.eventId, id), eq(eventAttendee.userId, ctx.actor.id)));
    // Absage: wer eingeladen hat bzw. die Verantwortlichen erfahren es (Zusagen sind still)
    if (input.response === 'no') {
      const to = [...new Set([...(row.responsibleIds ?? []), ...(a.invitedBy ? [a.invitedBy] : [])])];
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, eventId: id, kind: 'event', actorId: ctx.actor.id, title: `Absage: ${row.title}`, excerpt: whenText(row), userIds: to });
    }
    const [u] = await tx.update(projectEvent).set({ updatedAt: new Date(), version: row.version + 1 }).where(eq(projectEvent.id, id)).returning();
    await emitChanged(tx, ctx, opId, u!);
    return fullDto(tx, u!);
  });
}

/** Als durchgeführt festhalten (bzw. zurücknehmen): nur geplante, nicht abgesagte Termine, deren Beginn erreicht ist */
export async function complete(ctx: ScheduleCtx, id: string, input: { opId: string; completed: boolean }) {
  const { opId, ...request } = input;
  return runOperation<ProjectEventDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.complete', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockEvent(tx, ctx, id);
    if (input.completed) {
      if (row.cancelledAt) throw unprocessable('Ein abgesagter Termin kann nicht durchgeführt sein.');
      if (!row.startDay) throw unprocessable('Ein Entwurf ohne Datum kann nicht durchgeführt sein.');
      const started = row.startAt ? row.startAt.getTime() <= Date.now() : row.startDay <= utcToZoned(new Date(), row.timeZone).day;
      if (!started) throw unprocessable('Der Termin hat noch nicht begonnen.');
    }
    if (!!row.completedAt === input.completed) return fullDto(tx, row);
    const [u] = await tx
      .update(projectEvent)
      .set({ completedAt: input.completed ? new Date() : null, completedBy: input.completed ? ctx.actor.id : null, updatedAt: new Date(), version: row.version + 1 })
      .where(eq(projectEvent.id, id))
      .returning();
    await emitChanged(tx, ctx, opId, u!, input.completed ? 'event-completed' : 'event-reopened');
    return fullDto(tx, u!);
  });
}

function whenText(r: Row) {
  if (!r.startDay) return null;
  const d = r.startDay.split('-').reverse().join('.');
  if (r.allDay || !r.startAt) return r.endDay && r.endDay !== r.startDay ? `${d} – ${r.endDay.split('-').reverse().join('.')}` : d;
  return `${d}, ${utcToZoned(r.startAt, r.timeZone).time} Uhr`;
}

/** Preserve participants and reject destinations they cannot access. */
async function checkAreaParticipants(tx: Tx, ctx: ScheduleCtx, rows: Row[], areaId: string | null) {
  const attendees = await attendeesOf(tx, ctx.projectId, rows.map(row => row.id));
  const ids = new Set(rows.flatMap(row => [...row.responsibleIds, ...(attendees.get(row.id) ?? []).map(a => a.userId)]));
  for (const id of ids) {
    const [member] = await tx.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), eq(schema.projectMember.userId, id)));
    if (!member) throw unprocessable('Verantwortliche und Beteiligte müssen den Termin im Zielbereich weiterhin sehen können.');
    const access = await accessFor(tx, ctx.projectId, id, member.role);
    if (!access.sees(areaId) || !seesTool(access, 'events')) throw unprocessable('Verantwortliche und Beteiligte müssen den Termin im Zielbereich weiterhin sehen können.');
  }
}
export async function moveArea(ctx: ScheduleCtx, id: string, input: { opId: string; expectedVersion: number; sourceAreaId: string | null; areaId: string | null; scope: 'one' | 'following'; targetAreas?: { id: string; areaId: string | null }[]; expectedEvents: { id: string; version: number; areaId: string | null }[] }) {
  const { opId, ...request } = input;
  return runOperation<import('@werft/contracts').BusinessAreaMoveResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'event.area-move', request: { id, ...request } }, 200, async tx => {
    const root = await lockEvent(tx, ctx, id);
    if (root.version !== input.expectedVersion) throw versionConflict(eventDto(root));
    if (root.areaId !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const rows = input.scope === 'following' && root.seriesId ? await following(tx, root, true) : [root];
    if (rows.length !== input.expectedEvents.length || rows.some(row => {
      const expected = input.expectedEvents.find(e => e.id === row.id);
      return !ctxSees(ctx, row.areaId) || !expected || expected.version !== row.version || expected.areaId !== row.areaId;
    })) throw unprocessable('Die Terminserie hat sich geändert oder ist nicht vollständig sichtbar. Bitte wähle sie erneut.');
    if (input.targetAreas && (input.targetAreas.length !== rows.length || new Set(input.targetAreas.map(t => t.id)).size !== rows.length || input.targetAreas.some(t => !rows.some(row => row.id === t.id)))) throw unprocessable('Die Terminserie hat sich geändert oder ist nicht vollständig sichtbar. Bitte wähle sie erneut.');
    const targets = new Map<string, string | null>();
    for (const row of rows) {
      const areaId = await checkArea(tx, ctx, input.targetAreas ? input.targetAreas.find(t => t.id === row.id)!.areaId : input.areaId);
      if (!ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.');
      await checkAreaParticipants(tx, ctx, [row], areaId);
      targets.set(row.id, areaId);
    }
    const items = [];
    for (const row of rows) {
      const areaId = targets.get(row.id)!;
      const [updated] = await tx.update(projectEvent).set({ areaId, version: row.version + 1, updatedAt: new Date() }).where(eq(projectEvent.id, row.id)).returning();
      await retagEvents(tx, ctx.projectId, [row.id], areaId, true);
      await emitChanged(tx, ctx, opId, updated!);
      items.push({ id: row.id, areaId, version: updated!.version });
    }
    await emitAccessChanged(tx, ctx, opId);
    return { items };
  });
}
