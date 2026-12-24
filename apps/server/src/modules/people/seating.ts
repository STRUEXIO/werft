import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Companion, GuestField, GuestNumbersDto, PlanSeatingDto, SeatingDto, SeatingTable } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { PdfDoc } from '../../platform/pdf.js';
import { ctxSees } from '../access/service.js';
import { seesPeople, type PeopleCtx } from './service.js';

/**
 * ADR 0343: guest list and seating plan of an event. Same access as the registrations (people data: leads and members
 * switched on for it). The seating row holds only ids; names come from the registrations when read.
 */
const { eventSeating, eventRegistration, projectContact, projectEvent } = schema;
type Q = Tx | typeof db;

async function requirePeople(q: Q, ctx: PeopleCtx) {
  if (!(await seesPeople(q, ctx))) throw forbidden('Personendaten sieht nur, wen die Projektleitung dafür freigeschaltet hat.');
}

async function eventFor(q: Q, ctx: PeopleCtx, eventId: string) {
  const [e] = await q.select().from(projectEvent).where(and(eq(projectEvent.id, eventId), eq(projectEvent.projectId, ctx.projectId)));
  if (!e || !ctxSees(ctx, e.areaId)) throw notFound('Diesen Termin gibt es nicht mehr.');
  return e;
}

export interface Person {
  key: string;
  registrationId: string;
  name: string;
  main: boolean;
  child: boolean;
  menu: string;
  diet: string;
  group: string;
  extra: Record<string, string | boolean>;
}

/** Confirmed persons of an event (main person first, then companions) – the ones that get a seat */
export async function personsOf(q: Q, ctx: PeopleCtx, eventId: string): Promise<Person[]> {
  const rows = await q
    .select({ r: eventRegistration, c: projectContact })
    .from(eventRegistration)
    .innerJoin(projectContact, eq(projectContact.id, eventRegistration.contactId))
    .where(and(eq(eventRegistration.eventId, eventId), eq(eventRegistration.state, 'confirmed')))
    .orderBy(asc(projectContact.name));
  const out: Person[] = [];
  for (const { r, c } of rows) {
    if (!ctxSees(ctx, c.areaId)) continue;
    out.push({ key: r.id, registrationId: r.id, name: c.name, main: true, child: false, menu: r.menu, diet: r.diet, group: r.guestGroup, extra: r.extra ?? {} });
    r.companions.forEach((m: Companion, i: number) => out.push({ key: `${r.id}:${m.id}`, registrationId: r.id, name: m.name || `Begleitung ${i + 1} von ${c.name}`, main: false, child: m.child, menu: m.menu, diet: m.diet, group: r.guestGroup, extra: m.extra ?? {} }));
  }
  return out;
}

function dto(eventId: string, row: typeof eventSeating.$inferSelect | undefined, persons: Person[]): SeatingDto {
  const tables = row?.tables ?? [];
  const ids = new Set(tables.map((t) => t.id));
  const keys = new Set(persons.map((p) => p.key));
  // drop places of persons who cancelled or were removed, and of tables that are gone
  const places = Object.fromEntries(Object.entries(row?.places ?? {}).filter(([k, t]) => keys.has(k) && ids.has(t)));
  return { eventId, choiceLabel: row?.choiceLabel ?? 'Menü', fields: row?.fields ?? [], menus: row?.menus ?? [], tables, places, version: row?.version ?? 0 };
}

export async function getSeating(ctx: PeopleCtx, eventId: string): Promise<SeatingDto> {
  await requirePeople(db, ctx);
  await eventFor(db, ctx, eventId);
  const [row] = await db.select().from(eventSeating).where(eq(eventSeating.eventId, eventId));
  return dto(eventId, row, await personsOf(db, ctx, eventId));
}

export async function updateSeating(ctx: PeopleCtx, eventId: string, input: { opId: string; expectedVersion: number; patch: { choiceLabel?: string; fields?: GuestField[]; menus?: string[]; tables?: SeatingTable[]; places?: Record<string, string> } }) {
  const { opId, ...request } = input;
  return runOperation<SeatingDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'seating.update', request: { eventId, ...request } }, 200, async (tx) => {
    await requirePeople(tx, ctx);
    const e = await eventFor(tx, ctx, eventId);
    // the event row serialises concurrent first saves (there is no seating row yet)
    await tx.select({ id: projectEvent.id }).from(projectEvent).where(eq(projectEvent.id, eventId)).for('update');
    const [row] = await tx.select().from(eventSeating).where(eq(eventSeating.eventId, eventId));
    const persons = await personsOf(tx, ctx, eventId);
    if ((row?.version ?? 0) !== input.expectedVersion) throw versionConflict(dto(eventId, row, persons));
    const p = input.patch;
    const tables = p.tables ?? row?.tables ?? [];
    const ids = new Set(tables.map((t) => t.id));
    const keys = new Set(persons.map((x) => x.key));
    let places = p.places ?? row?.places ?? {};
    if (p.places) {
      for (const [k, t] of Object.entries(p.places)) {
        if (!keys.has(k)) throw unprocessable('Diese Person ist nicht (mehr) bestätigt.', { places: [k] });
        if (!ids.has(t)) throw unprocessable('Diesen Tisch gibt es nicht.', { places: [t] });
      }
    }
    // tables removed: their places go with them
    places = Object.fromEntries(Object.entries(places).filter(([, t]) => ids.has(t)));
    const values = { choiceLabel: p.choiceLabel ?? row?.choiceLabel ?? 'Menü', fields: p.fields ?? row?.fields ?? [], menus: p.menus ?? row?.menus ?? [], tables, places, updatedAt: new Date(), version: (row?.version ?? 0) + 1 };
    const [saved] = row
      ? await tx.update(eventSeating).set(values).where(eq(eventSeating.eventId, eventId)).returning()
      : await tx.insert(eventSeating).values({ eventId, workspaceId: ctx.workspaceId, projectId: ctx.projectId, ...values }).returning();
    // ids only – who may see people data loads it through the checked routes
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'people.changed', actorId: ctx.actor.id, opId, entityId: eventId, payload: { id: eventId, eventId, seating: true }, area: e.areaId });
    return dto(eventId, saved, persons);
  });
}

const fmtWhen = (e: typeof projectEvent.$inferSelect) =>
  [e.startDay ? new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${e.startDay}T12:00:00Z`)) : '', !e.allDay && e.startAt ? `${new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: e.timeZone }).format(e.startAt)} Uhr` : '', e.location ?? ''].filter(Boolean).join(' · ');

/** Counts for the kitchen: persons, children, per menu (persons without choice as “without indication”) */
export function menuCounts(persons: Person[], menus: string[]) {
  const by = new Map<string, number>(menus.map((m) => [m, 0]));
  for (const p of persons) by.set(p.menu || '', (by.get(p.menu || '') ?? 0) + 1);
  return [...by.entries()].filter(([m, n]) => m || n).map(([m, n]) => ({ menu: m, n }));
}

/** PDF: numbers for catering, seating plan per table, guest list A–Z with table */
export async function guestsPdf(ctx: PeopleCtx, eventId: string) {
  await requirePeople(db, ctx);
  const e = await eventFor(db, ctx, eventId);
  const persons = await personsOf(db, ctx, eventId);
  const [row] = await db.select().from(eventSeating).where(eq(eventSeating.eventId, eventId));
  const s = dto(eventId, row, persons);
  const tableOf = new Map(Object.entries(s.places));
  const tableName = new Map(s.tables.map((t) => [t.id, t.name]));
  const doc = new PdfDoc(`${e.title} · Gästeliste`);
  doc.text(e.title, { size: 18, bold: true, gap: 2 });
  doc.text(fmtWhen(e), { gray: true, gap: 6 });
  const children = persons.filter((p) => p.child).length;
  doc.text(`${persons.length} Personen bestätigt${children ? ` · davon ${children} ${children === 1 ? 'Kind' : 'Kinder'}` : ''} · ${persons.length - tableOf.size} ohne Platz`, { bold: true, gap: 4 });
  if (s.menus.length || persons.some((p) => p.menu)) {
    doc.text(s.choiceLabel, { size: 12, bold: true, gap: 2 });
    for (const m of menuCounts(persons, s.menus)) doc.text(`${m.menu || 'ohne Angabe'}: ${m.n}`, { size: 10 });
  }
  // ADR 0349: own guest fields – yes/no as counts, text per person below
  for (const f of s.fields.filter((x) => x.kind === 'check')) doc.text(`${f.name}: ${persons.filter((p) => p.extra[f.id] === true).length}`, { size: 10 });
  const textOf = (p: Person) => [p.diet.trim(), ...s.fields.filter((f) => f.kind === 'text' && typeof p.extra[f.id] === 'string' && (p.extra[f.id] as string).trim()).map((f) => `${f.name}: ${p.extra[f.id]}`), ...s.fields.filter((f) => f.kind === 'check' && p.extra[f.id] === true).map((f) => f.name)].filter(Boolean).join(' · ');
  const notes = persons.filter((p) => textOf(p));
  if (notes.length) {
    doc.space(4);
    doc.text('Hinweise und Angaben', { size: 12, bold: true, gap: 2 });
    for (const p of notes) doc.text(`${p.name}${tableOf.get(p.key) ? ` (${tableName.get(tableOf.get(p.key)!)})` : ''}: ${textOf(p)}`, { size: 10 });
  }
  if (s.tables.length) {
    doc.rule(8);
    doc.text('Tischplan', { size: 14, bold: true, gap: 4 });
    for (const t of s.tables) {
      const at = persons.filter((p) => tableOf.get(p.key) === t.id);
      doc.need(40);
      doc.row([{ text: `${t.name} – ${at.length}/${t.seats} Plätze${at.length > t.seats ? ' (überbelegt)' : ''}${t.note ? ` · ${t.note}` : ''}`, x: doc.left + 3, width: doc.width - 6, bold: true }], { size: 10, fill: [0.92, 0.92, 0.92] });
      for (const p of at) doc.row([{ text: p.name + (p.child ? ' (Kind)' : ''), x: doc.left + 12, width: 260 }, { text: p.menu, x: doc.left + 280, width: 110, gray: true }, { text: textOf(p), x: doc.left + 395, width: doc.width - 398, gray: true }], { pad: 1 });
      doc.space(4);
    }
  }
  doc.rule(8);
  doc.text('Gästeliste A–Z', { size: 14, bold: true, gap: 4 });
  doc.row([{ text: 'Name', x: doc.left + 3, width: 200, bold: true }, { text: 'Gruppe', x: doc.left + 210, width: 100, bold: true }, { text: s.choiceLabel, x: doc.left + 315, width: 100, bold: true }, { text: 'Tisch', x: doc.left + 420, width: doc.width - 423, bold: true }], { fill: [0.92, 0.92, 0.92] });
  [...persons].sort((a, b) => a.name.localeCompare(b.name, 'de')).forEach((p, i) => {
    doc.row([{ text: p.name + (p.child ? ' (Kind)' : ''), x: doc.left + 3, width: 200 }, { text: p.group, x: doc.left + 210, width: 100, gray: true }, { text: p.menu, x: doc.left + 315, width: 100 }, { text: tableName.get(tableOf.get(p.key) ?? '') ?? '–', x: doc.left + 420, width: doc.width - 423 }], i % 2 ? { fill: [0.97, 0.97, 0.97] } : {});
  });
  const name = `Gästeliste ${e.title}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) + '.pdf';
  return { name, data: Buffer.from(doc.bytes({ title: `Gästeliste ${e.title}` })) };
}

/**
 * ADR 0352: numbers of the confirmed guests of an event for run sheets and their share link – counts only, no names,
 * so they follow the run sheet's visibility, not the person data right.
 */
export async function guestNumbers(q: Q, eventIds: string[]): Promise<Map<string, GuestNumbersDto>> {
  const out = new Map<string, GuestNumbersDto>();
  const ids = [...new Set(eventIds)];
  if (!ids.length) return out;
  const events = await q.select({ id: projectEvent.id, title: projectEvent.title }).from(projectEvent).where(inArray(projectEvent.id, ids));
  const seats = await q.select().from(eventSeating).where(inArray(eventSeating.eventId, ids));
  const regs = await q.select().from(eventRegistration).where(and(inArray(eventRegistration.eventId, ids), eq(eventRegistration.state, 'confirmed')));
  for (const e of events) {
    const seat = seats.find((x) => x.eventId === e.id);
    const fields = seat?.fields ?? [];
    const menus = seat?.menus ?? [];
    const people: { child: boolean; menu: string; diet: string; extra: Record<string, string | boolean> }[] = [];
    for (const r of regs.filter((x) => x.eventId === e.id)) {
      people.push({ child: false, menu: r.menu, diet: r.diet, extra: r.extra ?? {} });
      for (const m of r.companions) people.push({ child: m.child, menu: m.menu, diet: m.diet, extra: m.extra ?? {} });
    }
    const by = new Map<string, number>(menus.map((m) => [m, 0]));
    for (const p of people) if (p.menu) by.set(p.menu, (by.get(p.menu) ?? 0) + 1);
    const textIds = fields.filter((f) => f.kind === 'text').map((f) => f.id);
    out.set(e.id, {
      eventId: e.id,
      eventTitle: e.title,
      persons: people.length,
      children: people.filter((p) => p.child).length,
      choiceLabel: seat?.choiceLabel ?? 'Menü',
      choices: [...by.entries()].filter(([, n]) => n > 0).map(([label, n]) => ({ label, n })),
      checks: fields.filter((f) => f.kind === 'check').map((f) => ({ name: f.name, n: people.filter((p) => p.extra[f.id] === true).length })).filter((c) => c.n > 0),
      withNotes: people.filter((p) => p.diet.trim() || textIds.some((id) => typeof p.extra[id] === 'string' && (p.extra[id] as string).trim())).length,
    });
  }
  return out;
}

/**
 * ADR 0357: guest-list tables for plans – occupancy and choices per table, counts only (no names), so they follow the
 * plan's visibility like the guest numbers of run sheets.
 */
export async function tableOccupancy(q: Q, eventIds: string[]): Promise<Map<string, PlanSeatingDto>> {
  const out = new Map<string, PlanSeatingDto>();
  const ids = [...new Set(eventIds)];
  if (!ids.length) return out;
  const seats = await q.select().from(eventSeating).where(inArray(eventSeating.eventId, ids));
  const regs = await q.select().from(eventRegistration).where(and(inArray(eventRegistration.eventId, ids), eq(eventRegistration.state, 'confirmed')));
  for (const seat of seats) {
    const people: { key: string; menu: string }[] = [];
    for (const r of regs.filter((x) => x.eventId === seat.eventId)) {
      people.push({ key: r.id, menu: r.menu });
      for (const m of r.companions) people.push({ key: `${r.id}:${m.id}`, menu: m.menu });
    }
    const tableIds = new Set(seat.tables.map((t) => t.id));
    const at = new Map<string, { taken: number; choices: Record<string, number> }>(seat.tables.map((t) => [t.id, { taken: 0, choices: {} }]));
    let unseated = 0;
    for (const p of people) {
      const tid = seat.places[p.key];
      if (!tid || !tableIds.has(tid)) {
        unseated++;
        continue;
      }
      const x = at.get(tid)!;
      x.taken++;
      if (p.menu) x.choices[p.menu] = (x.choices[p.menu] ?? 0) + 1;
    }
    out.set(seat.eventId, { choiceLabel: seat.choiceLabel, unseated, tables: seat.tables.map((t) => ({ id: t.id, name: t.name, seats: t.seats, shape: t.shape, ...at.get(t.id)! })) });
  }
  return out;
}

/** ADR 0357: who sits at which table (for the plan PDF of people who see person data) */
export async function tableNames(ctx: PeopleCtx, eventId: string): Promise<Map<string, string[]> | null> {
  if (!(await seesPeople(db, ctx))) return null;
  const [row] = await db.select().from(eventSeating).where(eq(eventSeating.eventId, eventId));
  if (!row) return null;
  const out = new Map<string, string[]>();
  for (const p of await personsOf(db, ctx, eventId)) {
    const tid = row.places[p.key];
    if (tid) out.set(tid, [...(out.get(tid) ?? []), p.name]);
  }
  return out;
}

/**
 * ADR 0355: name cards to cut out – one per confirmed person (companions too): name, table or group, and the choice
 * (e.g. the menu for the service). Eight per A4 page.
 */
export async function cardsPdf(ctx: PeopleCtx, eventId: string) {
  await requirePeople(db, ctx);
  const e = await eventFor(db, ctx, eventId);
  const persons = await personsOf(db, ctx, eventId);
  const [row] = await db.select().from(eventSeating).where(eq(eventSeating.eventId, eventId));
  const s = dto(eventId, row, persons);
  const tableName = new Map(s.tables.map((t) => [t.id, t.name]));
  const doc = new PdfDoc(`${e.title} · Namenskarten`);
  const cols = 2, rows = 4, gap = 10;
  const w = (doc.width - gap) / cols, h = (doc.top - 70 - (rows - 1) * gap) / rows;
  const sorted = [...persons].sort((a, b) => (tableName.get(s.places[a.key] ?? '') ?? '~').localeCompare(tableName.get(s.places[b.key] ?? '') ?? '~', 'de') || a.name.localeCompare(b.name, 'de'));
  if (!sorted.length) doc.text('Noch keine bestätigten Personen.', { gray: true });
  sorted.forEach((p, i) => {
    const n = i % (cols * rows);
    if (i > 0 && n === 0) doc.newPage();
    const x = doc.left + (n % cols) * (w + gap);
    const top = doc.top - Math.floor(n / cols) * (h + gap);
    doc.box(x, top, w, h);
    const cx = x + w / 2;
    doc.centered(p.name, cx, top - h / 2 + 4, 22, w - 24, { bold: true });
    const where = tableName.get(s.places[p.key] ?? '') ?? p.group;
    if (where) doc.centered(where, cx, top - h / 2 - 22, 12, w - 24, { gray: true });
    if (p.menu) doc.centered(`${s.choiceLabel}: ${p.menu}`, cx, top - h + 14, 9, w - 24, { gray: true });
    doc.centered(e.title, cx, top - 18, 9, w - 24, { gray: true });
  });
  return { name: `${e.title} Namenskarten`.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 150) + '.pdf', data: Buffer.from(doc.bytes({ title: `${e.title} – Namenskarten` })) };
}
