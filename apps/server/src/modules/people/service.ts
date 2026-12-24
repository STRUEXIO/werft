import { checkedSmallImage, smallImageBytes } from '../../platform/smallImage.js';
import { clearOrphanContactValues } from '../fields/contacts.js';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { Companion, ContactCreatedDto, ContactDto, ContactUsesDto, EventRegistrationsDto, PeopleAccessDto, RegistrationDto, RegistrationState, TaskContactDto } from '@werft/contracts';
import { forbidden, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaOf, areaCondition, ctxSees, seesIntake, stageOf, taskCondition, type Access, seesTool, seesData, emitAccessChanged, retagEvents } from '../access/service.js';
import * as intake from '../intake/service.js';
import { getProject } from '../projects/repository.js';
import { guestFromForm } from './guestForm.js';
import { workspaceProvider } from '../providers/schema.js';
import { eventDto, seatsOf } from '../schedule/service.js';
import type { ProjectCtx } from '../tasks/service.js';
const cl = schema.contentLink;
/** ADR 0117: Verknüpfungen eines gelöschten Kontakts/Einsatzes mit entfernen (keine verwaisten Verweise) */
const dropLinks = (tx: Tx, kind: 'contact' | 'shift', id: string) => tx.delete(cl).where(or(and(eq(cl.aKind, kind), eq(cl.aId, id)), and(eq(cl.bKind, kind), eq(cl.bId, id))));


/**
 * Personen & Teilnahme (W6, ADR 0080). Personendaten sehen nur die Projektleitung und ausdrücklich freigeschaltete
 * Mitglieder mit „Bearbeiten“ – nie Gäste, nie Linkgäste, nie über Ereignisse oder den Verlauf (Nutzlast nur
 * Kennungen). Plätze werden unter Sperre des Termins vergeben: keine Überbuchung durch Doppelklick oder gleichzeitige
 * Bestätigung. Nichts erzeugt automatisch ein Konto, eine Mitgliedschaft oder eine Mail.
 */
export type PeopleCtx = ProjectCtx & { role: string; access: Access };
type Q = Tx | typeof db;
const { projectContact, eventRegistration, projectEvent } = schema;
type Contact = typeof projectContact.$inferSelect;
type Registration = typeof eventRegistration.$inferSelect;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Gesondertes Recht: Leitung immer; Mitglieder nur mit „Bearbeiten“ UND Freischaltung durch die Leitung */
export async function seesPeople(q: Q, ctx: { projectId: string; actor: { id: string }; role: string; access?: Access }): Promise<boolean> {
  const p = ctx.role === 'member' ? await getProject(q, ctx.projectId) : null;
  return canReadPeople(ctx, p?.settings);
}

/** Shared policy for bulk readers that already loaded project settings. */
export function canReadPeople(ctx: { actor: { id: string }; role: string; access?: Access }, settings?: { peopleAccess?: string[] } | null): boolean {
  if (ctx.role === 'lead') return true;
  // ADR 0237: Gäste nur, wenn ausdrücklich freigegeben (nur lesen); Mitglieder nicht, wenn im Zugangsprofil abgewählt
  if (ctx.role === 'guest') return !!ctx.access?.tools?.has('people');
  if (ctx.role !== 'member' || stageOf(ctx.access) !== 'edit' || !seesTool(ctx.access, 'people')) return false;
  return !!settings?.peopleAccess?.includes(ctx.actor.id);
}

async function requirePeople(q: Q, ctx: PeopleCtx) {
  if (!(await seesPeople(q, ctx))) throw forbidden('Personendaten sieht nur, wen die Projektleitung dafür freigeschaltet hat.');
}

/** Bewusste Quellenzuordnung: ausschließlich der Name wird Teil des veröffentlichten Zitats. */
export async function quoteContactName(q: Q, ctx: ProjectCtx & { role: string }, id: string): Promise<string> {
  if (!(await seesPeople(q, ctx))) throw forbidden('Für die Kontaktwahl brauchst du Zugriff auf die Personen des Projekts.');
  const [contact] = await q.select({ name: projectContact.name, areaId: projectContact.areaId }).from(projectContact)
    .where(and(eq(projectContact.workspaceId, ctx.workspaceId), eq(projectContact.projectId, ctx.projectId), eq(projectContact.id, id)));
  if (!contact || !ctxSees(ctx, contact.areaId)) throw notFound('Diesen Kontakt gibt es nicht (mehr).');
  return contact.name;
}

function contactDto(c: Contact, registrations = 0, provider: ContactDto['provider'] = null): ContactDto {
  return {
    id: c.id,
    projectId: c.projectId,
    areaId: c.areaId,
    name: c.name,
    email: c.email,
    phone: c.phone,
    organization: c.organization,
    functionLabel: c.functionLabel,
    note: c.note,
    mobile: c.mobile,
    website: c.website,
    address: c.address,
    extraLabel: c.extraLabel,
    extraValue: c.extraValue,
    photoUrl: c.photo ? `/api/projects/${c.projectId}/people/${c.id}/photo?v=${c.updatedAt.getTime()}` : null,
    provider: c.providerId ? (provider ?? { id: c.providerId, name: '', trade: '' }) : null,
    sourceIntakeId: c.sourceIntakeId,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    version: c.version,
    registrations,
  };
}

async function emitPeople(tx: Tx, ctx: PeopleCtx, opId: string, id: string, areaId: string | null, extra: Record<string, unknown> = {}) {
  // nur Kennungen – wer Daten sehen darf, lädt sie über die geprüften Lesewege
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'people.changed', actorId: ctx.actor.id, opId, entityId: id, payload: { id, ...extra }, area: areaId });
}

/** Belegung eines Termins an alle, die ihn sehen (nur Zahlen) */
async function emitSeats(tx: Tx, ctx: PeopleCtx, opId: string, eventId: string) {
  const [e] = await tx.select().from(projectEvent).where(eq(projectEvent.id, eventId));
  if (!e) return;
  const seats = await seatsTx(tx, [eventId]);
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'event.changed', actorId: ctx.actor.id, opId, entityId: e.id, payload: eventDto(e, seats.get(e.id)), area: e.areaId });
}

async function seatsTx(tx: Tx, ids: string[]) {
  const m = new Map<string, { confirmed: number; requested: number; waitlist: number }>();
  const rows = await tx
    .select({ eventId: eventRegistration.eventId, state: eventRegistration.state, n: sql<number>`count(*)::int` })
    .from(eventRegistration)
    .where(inArray(eventRegistration.eventId, ids))
    .groupBy(eventRegistration.eventId, eventRegistration.state);
  for (const r of rows) {
    const s = m.get(r.eventId) ?? { confirmed: 0, requested: 0, waitlist: 0 };
    if (r.state !== 'cancelled') s[r.state] = r.n;
    m.set(r.eventId, s);
  }
  return m;
}

/* ---------- Freischaltung ---------- */

export async function accessInfo(ctx: PeopleCtx): Promise<PeopleAccessDto> {
  const allowed = await seesPeople(db, ctx);
  const p = await getProject(db, ctx.projectId);
  return { allowed, userIds: ctx.role === 'lead' ? (p?.settings?.peopleAccess ?? []) : [], retentionDays: allowed ? (p?.settings?.peopleRetentionDays ?? null) : null };
}

/** Nur die Leitung; nur Mitglieder (keine Gäste) – Stufe „Bearbeiten“ prüft das Lesen zusätzlich */
export async function setAccess(ctx: PeopleCtx, input: { opId: string; userIds: string[]; retentionDays?: number | null }) {
  return runOperation<PeopleAccessDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'people.access', request: { projectId: ctx.projectId, userIds: input.userIds, retentionDays: input.retentionDays } }, 200, async (tx) => {
    if (ctx.role !== 'lead') throw forbidden('Das darf nur die Projektleitung.');
    const [row] = await tx.select().from(schema.project).where(eq(schema.project.id, ctx.projectId)).for('update');
    if (!row) throw notFound();
    const ids = [...new Set(input.userIds)];
    if (ids.length) {
      const ms = await tx.select({ userId: schema.projectMember.userId, role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, ctx.projectId), inArray(schema.projectMember.userId, ids)));
      if (ms.length !== ids.length || ms.some((m) => m.role === 'guest')) throw unprocessable('Freischalten lassen sich nur Mitglieder des Projekts – keine Gäste.', { userIds: ['kein Mitglied'] });
    }
    await tx
      .update(schema.project)
      .set({ settings: { ...(row.settings ?? {}), peopleAccess: ids, ...(input.retentionDays !== undefined ? { peopleRetentionDays: input.retentionDays } : {}) }, version: row.version + 1 })
      .where(eq(schema.project.id, row.id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId: input.opId, entityId: row.id, payload: { projectId: row.id } });
    return { allowed: true, userIds: ids, retentionDays: input.retentionDays !== undefined ? input.retentionDays : (row.settings?.peopleRetentionDays ?? null) };
  });
}

/* ---------- ADR 0227: Beteiligte an Aufgaben ---------- */

/** Kontakte mit ihren Rollen je Aufgabe – nur sichtbare, nicht archivierte Hauptaufgaben und sichtbare Kontakte */
export async function taskContacts(ctx: PeopleCtx): Promise<TaskContactDto[]> {
  await requirePeople(db, ctx);
  const { linkRole, task } = schema;
  const rows = await db
    .select({ taskId: linkRole.targetId, contactId: projectContact.id, name: projectContact.name, areaId: projectContact.areaId, role: linkRole.role, completedAt: task.completedAt, taskAreaId: task.areaId })
    .from(linkRole)
    .innerJoin(projectContact, eq(projectContact.id, linkRole.contactId))
    .innerJoin(task, eq(task.id, linkRole.targetId))
    .where(and(eq(linkRole.projectId, ctx.projectId), eq(linkRole.targetKind, 'task'), eq(task.projectId, ctx.projectId), sql`${task.archivedAt} is null`, sql`${task.parentId} is null`, taskCondition(ctx.access)))
    .orderBy(asc(projectContact.name), asc(linkRole.role));
  const out = new Map<string, TaskContactDto>();
  for (const r of rows) {
    if (!ctxSees(ctx, r.areaId)) continue;
    const key = `${r.taskId}:${r.contactId}`;
    const hit = out.get(key);
    if (hit) hit.roles.push(r.role);
    else out.set(key, { taskId: r.taskId, contactId: r.contactId, name: r.name, roles: [r.role], done: !!r.completedAt, areaId: r.taskAreaId });
  }
  return [...out.values()];
}

/* ---------- Kontakte ---------- */

export async function listContacts(ctx: PeopleCtx, query?: string): Promise<ContactDto[]> {
  await requirePeople(db, ctx);
  const q = query?.trim();
  const rows = (
    await db
      .select()
      .from(projectContact)
      .where(and(eq(projectContact.projectId, ctx.projectId), q ? or(ilike(projectContact.name, `%${q}%`), ilike(projectContact.email, `%${q}%`), ilike(projectContact.organization, `%${q}%`)) : undefined))
      .orderBy(asc(projectContact.name))
      .limit(1000)
  ).filter((c) => ctxSees(ctx, c.areaId));
  const counts = new Map<string, number>();
  if (rows.length) {
    const rs = await db
      .select({ contactId: eventRegistration.contactId, n: sql<number>`count(*)::int` })
      .from(eventRegistration)
      .where(and(inArray(eventRegistration.contactId, rows.map((r) => r.id)), ne(eventRegistration.state, 'cancelled')))
      .groupBy(eventRegistration.contactId);
    for (const r of rs) counts.set(r.contactId, r.n);
  }
  const providers = await providersOf(db, ctx.workspaceId, rows.map((r) => r.providerId));
  return rows.map((r) => contactDto(r, counts.get(r.id) ?? 0, r.providerId ? (providers.get(r.providerId) ?? null) : null));
}

/** ADR 0351: name and trade of linked providers (same workspace only) */
async function providersOf(q: Q, workspaceId: string, ids: (string | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const m = new Map<string, { id: string; name: string; trade: string }>();
  if (!want.length) return m;
  const rows = await q.select({ id: workspaceProvider.id, name: workspaceProvider.name, trade: workspaceProvider.trade }).from(workspaceProvider).where(and(eq(workspaceProvider.workspaceId, workspaceId), inArray(workspaceProvider.id, want)));
  for (const r of rows) m.set(r.id, r);
  return m;
}

async function checkProvider(q: Q, ctx: PeopleCtx, providerId: string | null | undefined) {
  if (!providerId) return null;
  const m = await providersOf(q, ctx.workspaceId, [providerId]);
  const p = m.get(providerId);
  if (!p) throw unprocessable('Diesen Dienstleister gibt es im Verzeichnis nicht (mehr).', { providerId: ['unbekannt'] });
  return p;
}

async function withProvider(q: Q, ctx: PeopleCtx, c: Contact, registrations = 0) {
  return contactDto(c, registrations, c.providerId ? ((await providersOf(q, ctx.workspaceId, [c.providerId])).get(c.providerId) ?? null) : null);
}

/**
 * ADR 0351: where the contact is named in the project – run sheet rows ("Wer") and material rows (supplier), matched by
 * name, organisation or linked provider (case-insensitive, at least three letters). Only tools the person can see.
 */
async function usesOf(ctx: PeopleCtx, c: Contact, providerName: string | null): Promise<ContactUsesDto> {
  const needles = [...new Set([c.name, c.organization, providerName].map((x) => (x ?? '').trim().toLowerCase()).filter((x) => x.length >= 3))];
  const hit = (v: string) => { const s = v.toLowerCase(); return !!s && needles.some((n) => s.includes(n)); };
  const out: ContactUsesDto = { runSheets: [], materials: [] };
  if (!needles.length) return out;
  if (seesTool(ctx.access, 'events')) {
    const rs = await db.select({ id: schema.runSheet.id, title: schema.runSheet.title, day: schema.runSheet.day, areaId: schema.runSheet.areaId, rows: schema.runSheet.rows }).from(schema.runSheet).where(eq(schema.runSheet.projectId, ctx.projectId)).orderBy(asc(schema.runSheet.day));
    for (const r of rs) {
      if (!ctxSees(ctx, r.areaId)) continue;
      const n = r.rows.filter((x) => hit(x.who ?? '')).length;
      if (n) out.runSheets.push({ id: r.id, title: r.title, day: r.day, rows: n });
    }
  }
  if (seesData(ctx.access, 'resources')) {
    const ms = await db.select({ id: schema.materialList.id, title: schema.materialList.title, areaId: schema.materialList.areaId, rows: schema.materialList.rows }).from(schema.materialList).where(eq(schema.materialList.projectId, ctx.projectId));
    for (const m of ms) {
      if (!ctxSees(ctx, m.areaId)) continue;
      const n = m.rows.filter((x) => hit(x.supplier ?? '')).length;
      if (n) out.materials.push({ id: m.id, title: m.title, rows: n });
    }
  }
  return out;
}

async function lockContact(tx: Tx, ctx: PeopleCtx, id: string) {
  const [c] = await tx.select().from(projectContact).where(and(eq(projectContact.id, id), eq(projectContact.projectId, ctx.projectId))).for('update');
  if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diesen Kontakt gibt es nicht (mehr).');
  return c;
}

async function similarTo(q: Q, projectId: string, email: string | null, except: string, access: Access) {
  if (!email) return [];
  return q.select({ id: projectContact.id, name: projectContact.name }).from(projectContact).where(and(eq(projectContact.projectId, projectId), eq(projectContact.email, email), ne(projectContact.id, except), areaCondition(access, projectContact.areaId))).limit(5);
}

type ContactExtras = { mobile?: string | null; website?: string | null; address?: string | null; extraLabel?: string | null; extraValue?: string | null; photo?: string | null; providerId?: string | null };
async function insertContact(tx: Tx, ctx: PeopleCtx, input: { id: string; name: string; email?: string | null; phone?: string | null; organization?: string | null; functionLabel?: string | null; note?: string | null; areaId?: string | null; sourceIntakeId?: string | null } & ContactExtras) {
  let areaId: string | null = null;
  if (input.areaId) {
    const at = await areaOf(tx, 'area', input.areaId);
    if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, input.areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
    areaId = input.areaId;
  }
  const [dup] = await tx.select({ id: projectContact.id }).from(projectContact).where(eq(projectContact.id, input.id));
  if (dup) throw idTaken();
  const [c] = await tx
    .insert(projectContact)
    .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, name: input.name, email: input.email ?? null, phone: input.phone ?? null, organization: input.organization ?? null, functionLabel: input.functionLabel ?? null, note: input.note ?? null, mobile: input.mobile ?? null, website: input.website ?? null, address: input.address ?? null, extraLabel: input.extraLabel ?? null, extraValue: input.extraValue ?? null, photo: checkedPhoto(input.photo), providerId: input.providerId ?? null, sourceIntakeId: input.sourceIntakeId ?? null, createdBy: ctx.actor.id })
    .returning();
  return c!;
}

export async function createContact(ctx: PeopleCtx, input: { opId: string; id: string; name: string; email?: string | null; phone?: string | null; organization?: string | null; functionLabel?: string | null; note?: string | null; areaId?: string | null } & ContactExtras) {
  const { opId, ...request } = input;
  return runOperation<ContactCreatedDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'people.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    await requirePeople(tx, ctx);
    await checkProvider(tx, ctx, input.providerId);
    const c = await insertContact(tx, ctx, input);
    await emitPeople(tx, ctx, opId, c.id, c.areaId);
    return { contact: await withProvider(tx, ctx, c), similar: await similarTo(tx, ctx.projectId, c.email, c.id, ctx.access) };
  });
}

export async function updateContact(ctx: PeopleCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<Pick<Contact, 'name' | 'email' | 'phone' | 'organization' | 'functionLabel' | 'note' | 'mobile' | 'website' | 'address' | 'extraLabel' | 'extraValue' | 'photo' | 'providerId'>> }) {
  const { opId, ...request } = input;
  return runOperation<ContactDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'people.update', request: { id, ...request } }, 200, async (tx) => {
    await requirePeople(tx, ctx);
    const c = await lockContact(tx, ctx, id);
    if (c.version !== input.expectedVersion) throw versionConflict(await withProvider(tx, ctx, c));
    if (input.patch.providerId) await checkProvider(tx, ctx, input.patch.providerId);
    const [u] = await tx
      .update(projectContact)
      .set({ ...input.patch, ...('photo' in input.patch ? { photo: checkedPhoto(input.patch.photo) } : {}), version: c.version + 1, updatedAt: new Date() })
      .where(eq(projectContact.id, id))
      .returning();
    await emitPeople(tx, ctx, opId, id, u!.areaId);
    return withProvider(tx, ctx, u!);
  });
}

/** Löschen (Datenschutz): Kontakt samt Anmeldungen – Belegung der Termine wird neu gezählt */
export async function removeContact(ctx: PeopleCtx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'people.remove', request: { id } }, 200, async (tx) => {
    await requirePeople(tx, ctx);
    const c = await lockContact(tx, ctx, id);
    const events = (await tx.select({ eventId: eventRegistration.eventId }).from(eventRegistration).where(eq(eventRegistration.contactId, id))).map((r) => r.eventId);
    await dropLinks(tx, 'contact', id);
    await tx.delete(projectContact).where(eq(projectContact.id, id));
    // ADR 0238: Kontaktfelder, in denen die Person stand, werden leer
    if ((await clearOrphanContactValues(tx, ctx.projectId)).length) await emitAccessChanged(tx, ctx, opId);
    await emitPeople(tx, ctx, opId, id, c.areaId, { removed: true });
    for (const e of new Set(events)) await emitSeats(tx, ctx, opId, e);
    return { id };
  });
}

/* ---------- Anmeldungen ---------- */

function registrationDto(r: Registration, c: Pick<Contact, 'name' | 'email'>, waitlistPosition: number | null): RegistrationDto {
  return {
    id: r.id,
    eventId: r.eventId,
    contactId: r.contactId,
    contactName: c.name,
    contactEmail: c.email,
    state: r.state,
    intakeItemId: r.intakeItemId,
    waitlistPosition,
    attended: r.attended,
    attendedAt: r.attendedAt?.toISOString() ?? null,
    menu: r.menu,
    diet: r.diet,
    group: r.guestGroup,
    extra: r.extra ?? {},
    companions: r.companions,
    createdAt: r.createdAt.toISOString(),
    version: r.version,
  };
}

async function eventFor(q: Q, ctx: PeopleCtx, eventId: string, lock = false) {
  const where = and(eq(projectEvent.id, eventId), eq(projectEvent.projectId, ctx.projectId));
  const [e] = lock ? await q.select().from(projectEvent).where(where).for('update') : await q.select().from(projectEvent).where(where);
  if (!e || !ctxSees(ctx, e.areaId)) throw notFound('Diesen Termin gibt es nicht mehr.');
  return e;
}

export async function listRegistrations(ctx: PeopleCtx, eventId: string): Promise<EventRegistrationsDto> {
  await requirePeople(db, ctx);
  const e = await eventFor(db, ctx, eventId);
  const rows = await db
    .select({ r: eventRegistration, c: projectContact })
    .from(eventRegistration)
    .innerJoin(projectContact, eq(projectContact.id, eventRegistration.contactId))
    .where(eq(eventRegistration.eventId, eventId))
    .orderBy(asc(eventRegistration.createdAt));
  const visible = rows.filter((x) => ctxSees(ctx, x.c.areaId));
  const waiting = visible.filter((x) => x.r.state === 'waitlist').sort((a, b) => (a.r.waitlistedAt?.getTime() ?? 0) - (b.r.waitlistedAt?.getTime() ?? 0));
  const pos = new Map(waiting.map((x, i) => [x.r.id, i + 1]));
  const seats = (await seatsOf([eventId])).get(eventId) ?? { confirmed: 0, requested: 0, waitlist: 0 };
  return { items: visible.map((x) => registrationDto(x.r, x.c, pos.get(x.r.id) ?? null)), capacity: e.capacity, seats };
}

/** Platz bestätigen nur, wenn frei – unter Sperre des Termins (zählt in derselben Transaktion) */
async function confirmable(tx: Tx, e: { id: string; capacity: number | null }) {
  if (e.capacity === null) return true;
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(eventRegistration).where(and(eq(eventRegistration.eventId, e.id), eq(eventRegistration.state, 'confirmed')));
  return (r?.n ?? 0) < e.capacity;
}
const full = () => unprocessable('Alle Plätze sind vergeben – setze die Anmeldung auf die Warteliste.', { state: ['voll'] });

async function insertRegistration(tx: Tx, ctx: PeopleCtx, opId: string, input: { id: string; eventId: string; contactId: string; state: 'requested' | 'confirmed'; intakeItemId?: string | null }) {
  const e = await eventFor(tx, ctx, input.eventId, true);
  if (e.cancelledAt) throw unprocessable('Der Termin ist abgesagt.');
  const [c] = await tx.select().from(projectContact).where(and(eq(projectContact.id, input.contactId), eq(projectContact.projectId, ctx.projectId)));
  if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diesen Kontakt gibt es nicht (mehr).');
  const [dup] = await tx.select({ id: eventRegistration.id }).from(eventRegistration).where(eq(eventRegistration.id, input.id));
  if (dup) throw idTaken();
  const [twice] = await tx.select({ id: eventRegistration.id }).from(eventRegistration).where(and(eq(eventRegistration.eventId, input.eventId), eq(eventRegistration.contactId, input.contactId)));
  if (twice) throw unprocessable(`${c.name} ist für diesen Termin schon angemeldet.`, { contactId: ['schon angemeldet'] });
  if (input.state === 'confirmed' && !(await confirmable(tx, e))) throw full();
  const [r] = await tx
    .insert(eventRegistration)
    .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, eventId: input.eventId, contactId: input.contactId, state: input.state, intakeItemId: input.intakeItemId ?? null, createdBy: ctx.actor.id })
    .returning();
  await emitPeople(tx, ctx, opId, r!.id, e.areaId, { eventId: e.id });
  await emitSeats(tx, ctx, opId, e.id);
  return { r: r!, c };
}

export async function createRegistration(ctx: PeopleCtx, eventId: string, input: { opId: string; id: string; contactId: string; state: 'requested' | 'confirmed' }) {
  const { opId, ...request } = input;
  return runOperation<RegistrationDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'registration.create', request: { eventId, ...request } }, 201, async (tx) => {
    await requirePeople(tx, ctx);
    const { r, c } = await insertRegistration(tx, ctx, opId, { ...input, eventId });
    return registrationDto(r, c, null);
  });
}

/**
 * Zustand ändern (bestätigen prüft den Platz unter Sperre; Warteliste merkt die Reihenfolge) oder Anwesenheit
 * festhalten (nur bei bestätigten). Ein freiwerdender Platz rückt nicht still nach – „Nachrücken“ ist ein Schritt.
 */
export async function updateRegistration(ctx: PeopleCtx, id: string, input: { opId: string; expectedVersion: number; patch: { state?: RegistrationState; attended?: boolean | null; menu?: string; diet?: string; group?: string; extra?: Record<string, string | boolean>; companions?: Companion[] } }) {
  const { opId, ...request } = input;
  return runOperation<RegistrationDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'registration.update', request: { id, ...request } }, 200, async (tx) => {
    await requirePeople(tx, ctx);
    const [pre] = await tx.select().from(eventRegistration).where(and(eq(eventRegistration.id, id), eq(eventRegistration.projectId, ctx.projectId)));
    if (!pre) throw notFound('Diese Anmeldung gibt es nicht (mehr).');
    const e = await eventFor(tx, ctx, pre.eventId, true); // Sperrreihenfolge: Termin → Anmeldung
    const [r] = await tx.select().from(eventRegistration).where(eq(eventRegistration.id, id)).for('update');
    const [c] = await tx.select().from(projectContact).where(eq(projectContact.id, r!.contactId));
    if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diese Anmeldung gibt es nicht (mehr).');
    if (r!.version !== input.expectedVersion) throw versionConflict(registrationDto(r!, c, null));
    const p = input.patch;
    const next: Partial<typeof eventRegistration.$inferInsert> = { version: r!.version + 1, updatedAt: new Date() };
    if (p.state !== undefined && p.state !== r!.state) {
      if (p.state === 'confirmed' && !(await confirmable(tx, e))) throw full();
      next.state = p.state;
      next.waitlistedAt = p.state === 'waitlist' ? new Date() : null;
      if (p.state !== 'confirmed') (next.attended = null), (next.attendedAt = null), (next.attendedBy = null);
    }
    if (p.attended !== undefined) {
      if ((next.state ?? r!.state) !== 'confirmed') throw unprocessable('Anwesenheit gibt es nur für bestätigte Anmeldungen.');
      next.attended = p.attended;
      next.attendedAt = p.attended === null ? null : new Date();
      next.attendedBy = p.attended === null ? null : ctx.actor.id;
    }
    // ADR 0343: guest list details – for every state (a requested guest can already choose a menu)
    if (p.menu !== undefined) next.menu = p.menu;
    if (p.diet !== undefined) next.diet = p.diet;
    if (p.group !== undefined) next.guestGroup = p.group;
    if (p.extra !== undefined) next.extra = p.extra;
    if (p.companions !== undefined) next.companions = p.companions;
    const [u] = await tx.update(eventRegistration).set(next).where(eq(eventRegistration.id, id)).returning();
    await emitPeople(tx, ctx, opId, id, e.areaId, { eventId: e.id });
    await emitSeats(tx, ctx, opId, e.id);
    return registrationDto(u!, c, null);
  });
}

/** Nachrücken: die erste Anmeldung der Warteliste bestätigen, wenn ein Platz frei ist */
export async function promote(ctx: PeopleCtx, eventId: string, opId: string) {
  return runOperation<RegistrationDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'registration.promote', request: { eventId } }, 200, async (tx) => {
    await requirePeople(tx, ctx);
    const e = await eventFor(tx, ctx, eventId, true);
    if (!(await confirmable(tx, e))) throw unprocessable('Es ist kein Platz frei.');
    const [first] = await tx
      .select()
      .from(eventRegistration)
      .where(and(eq(eventRegistration.eventId, eventId), eq(eventRegistration.state, 'waitlist')))
      .orderBy(asc(eventRegistration.waitlistedAt), asc(eventRegistration.createdAt))
      .limit(1)
      .for('update');
    if (!first) throw unprocessable('Auf der Warteliste steht niemand.');
    const [c] = await tx.select().from(projectContact).where(eq(projectContact.id, first.contactId));
    if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diese Anmeldung gibt es nicht (mehr).');
    const [u] = await tx.update(eventRegistration).set({ state: 'confirmed', waitlistedAt: null, version: first.version + 1, updatedAt: new Date() }).where(eq(eventRegistration.id, first.id)).returning();
    await emitPeople(tx, ctx, opId, first.id, e.areaId, { eventId });
    await emitSeats(tx, ctx, opId, eventId);
    return registrationDto(u!, c!, null);
  });
}

/** Anmeldungen eines Kontakts (über sichtbare Termine) */
export async function contactRegistrations(ctx: PeopleCtx, contactId: string) {
  await requirePeople(db, ctx);
  const [c] = await db.select().from(projectContact).where(and(eq(projectContact.id, contactId), eq(projectContact.projectId, ctx.projectId)));
  if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diesen Kontakt gibt es nicht (mehr).');
  const rows = await db
    .select({ r: eventRegistration, title: projectEvent.title, day: projectEvent.startDay, areaId: projectEvent.areaId })
    .from(eventRegistration)
    .innerJoin(projectEvent, eq(projectEvent.id, eventRegistration.eventId))
    .where(eq(eventRegistration.contactId, contactId))
    .orderBy(desc(projectEvent.startDay));
  const contact = await withProvider(db, ctx, c);
  return { contact, items: rows.filter((x) => ctxSees(ctx, x.areaId)).map((x) => ({ ...registrationDto(x.r, c, null), eventTitle: x.title, eventDay: x.day })), uses: await usesOf(ctx, c, contact.provider?.name ?? null) };
}

/* ---------- Anmeldung aus dem Eingang ---------- */

/**
 * „Anmeldung übernehmen“: Kontakt aus Absendername/-adresse anlegen (oder einen gewählten nehmen), Anmeldung
 * „angefragt“ mit Herkunft, Vorgang ↔ Termin verknüpft und „Zugeordnet“. Gleiche Adresse = Prüfhinweis, kein Zusammenführen.
 */
export async function takeover(ctx: PeopleCtx, itemId: string, input: { opId: string; eventId: string; contactId?: string; registrationId: string }) {
  const { opId, ...request } = input;
  return runOperation<{ registration: RegistrationDto; contact: ContactDto; similar: { id: string; name: string }[] }>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'registration.intake', request: { itemId, ...request } },
    201,
    async (tx) => {
      if (!seesIntake(ctx.access)) throw notFound();
      await requirePeople(tx, ctx);
      const e = await eventFor(tx, ctx, input.eventId);
      const sender = await intake.takeoverTx(tx, ctx, opId, itemId, { id: e.id, areaId: e.areaId });
      let contact: Contact;
      if (input.contactId) {
        const [c] = await tx.select().from(projectContact).where(and(eq(projectContact.id, input.contactId), eq(projectContact.projectId, ctx.projectId)));
        if (!c || !ctxSees(ctx, c.areaId)) throw notFound('Diesen Kontakt gibt es nicht (mehr).');
        contact = c;
      } else {
        const name = sender.senderName?.trim() || sender.senderEmail || sender.subject;
        // Kontakt liegt im Bereich des Vorgangs – nie offener als die Quelle
        contact = await insertContact(tx, ctx, { id: randomUUID(), name: name.slice(0, 200), email: sender.senderEmail?.toLowerCase() ?? null, areaId: sender.areaId, sourceIntakeId: itemId });
        await emitPeople(tx, ctx, opId, contact.id, contact.areaId);
      }
      let { r } = await insertRegistration(tx, ctx, opId, { id: input.registrationId, eventId: e.id, contactId: contact.id, state: 'requested', intakeItemId: itemId });
      // ADR 0343: an RSVP form brings its party size, menu choice and food notes along
      const [receipt] = await tx.select({ payload: schema.intakeReceipt.payload }).from(schema.intakeReceipt).where(and(eq(schema.intakeReceipt.itemId, itemId), sql`${schema.intakeReceipt.payload} is not null`)).limit(1);
      const form = receipt?.payload as { fields?: { key: string; label: string; kind: string }[]; answers?: Record<string, unknown> } | null | undefined;
      if (form?.fields && form.answers) {
        const g = guestFromForm(form.fields, form.answers);
        if (g.menu || g.diet || g.companions) [r] = (await tx.update(eventRegistration).set({ ...(g.menu ? { menu: g.menu } : {}), ...(g.diet ? { diet: g.diet } : {}), ...(g.companions ? { companions: g.companions } : {}) }).where(eq(eventRegistration.id, r.id)).returning()) as [typeof r];
      }
      return { registration: registrationDto(r, contact, null), contact: contactDto(contact), similar: input.contactId ? [] : await similarTo(tx, ctx.projectId, contact.email, contact.id, ctx.access) };
    },
  );
}


/* ---------- Export und Aufbewahrung (ADR 0081) ---------- */

/** CSV ohne Formel-Einschleusung (Tabellenprogramme werten =, +, -, @ aus) */
const cell = (v: string | null | undefined) => {
  const x = (v ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
  return /[";]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: (string | null | undefined)[][]) => '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
const STATE_DE: Record<RegistrationState, string> = { requested: 'angefragt', confirmed: 'bestätigt', waitlist: 'Warteliste', cancelled: 'abgesagt' };

export async function exportRegistrations(ctx: PeopleCtx, eventId: string) {
  const r = await listRegistrations(ctx, eventId);
  const [e] = await db.select({ title: projectEvent.title }).from(projectEvent).where(eq(projectEvent.id, eventId));
  const contacts = new Map((await listContacts(ctx)).map((c) => [c.id, c]));
  const rows: (string | null)[][] = [['Name', 'E-Mail', 'Telefon', 'Organisation', 'Zustand', 'Warteliste', 'Anwesend', 'Gruppe', 'Menü', 'Hinweise', 'Begleitung']];
  for (const x of r.items) {
    const c = contacts.get(x.contactId);
    rows.push([x.contactName, x.contactEmail, c?.phone ?? null, c?.organization ?? null, STATE_DE[x.state], x.waitlistPosition ? String(x.waitlistPosition) : '', x.attended === null ? '' : x.attended ? 'ja' : 'nein', x.group, x.menu, x.diet, x.companions.map((m) => [m.name || 'Begleitung', m.child ? 'Kind' : '', m.menu, m.diet].filter(Boolean).join(' – ')).join('; ')]);
  }
  return { name: `Anmeldungen ${e?.title ?? ''}`.trim(), body: csv(rows) };
}

export async function exportContacts(ctx: PeopleCtx) {
  // ADR 0135: Mitwirkung (Rolle und Beitrag) – nur an Anlässen, die die exportierende Person sieht
  const { linkedItems } = await import('../links/service.js');
  const rows: (string | null)[][] = [['Name', 'E-Mail', 'Telefon', 'Mobil', 'Website', 'Adresse', 'Weiterer Kontaktweg', 'Organisation', 'Funktion', 'Notiz', 'Anmeldungen', 'Mitwirkung']];
  for (const c of await listContacts(ctx)) {
    const items = await linkedItems(db, ctx.projectId, { kind: 'contact', id: c.id }, ctx.access, true);
    const roles = items.flatMap((x) => (x.roles ?? []).map((r) => `${r.role}: ${x.title}${r.contribution ? ` (${r.contribution})` : ''}`));
    rows.push([c.name, c.email, c.phone, c.mobile, c.website, c.address, c.extraLabel || c.extraValue ? `${c.extraLabel ?? ''}: ${c.extraValue ?? ''}` : null, c.organization, c.functionLabel, c.note, String(c.registrations), roles.join(' | ')]);
  }
  return { name: 'Kontakte', body: csv(rows) };
}

const checkedPhoto = (photo: string | null | undefined) => checkedSmallImage(photo);

/** ADR 0250: profile picture as bytes – same visibility as the contact (personal-data right, area) */
export async function contactPhoto(ctx: PeopleCtx, id: string): Promise<{ type: string; bytes: Buffer } | null> {
  await requirePeople(db, ctx);
  const [c] = await db.select({ photo: projectContact.photo, areaId: projectContact.areaId }).from(projectContact).where(and(eq(projectContact.id, id), eq(projectContact.projectId, ctx.projectId)));
  if (!c || !c.photo || !ctxSees(ctx, c.areaId)) return null;
  return smallImageBytes(c.photo);
}

/**
 * Aufbewahrung: je Projekt mit Frist Kontakte löschen, deren letzter Termin (bzw. ohne Anmeldung: letzte Änderung)
 * länger als N Tage zurückliegt. Samt Anmeldungen; Belegung neu (Ereignis an alle, die den Termin sehen).
 */
export async function purgePeople(today: string) {
  const projects = await db.select({ id: schema.project.id, workspaceId: schema.project.workspaceId, settings: schema.project.settings }).from(schema.project);
  let removed = 0;
  for (const p of projects) {
    const days = p.settings?.peopleRetentionDays;
    if (!days) continue;
    const rows = await db.execute<{ id: string }>(sql`
      select c.id from ${projectContact} c
      where c.project_id = ${p.id}
        and greatest(
          coalesce((select max(coalesce(e.end_day, e.start_day)) from ${eventRegistration} r join ${projectEvent} e on e.id = r.event_id where r.contact_id = c.id), (c.updated_at at time zone 'UTC')::date),
          (c.updated_at at time zone 'UTC')::date
        ) < (${today}::date - ${days}::int)`);
    for (const r of rows) {
      await db.transaction(async (tx) => {
        const events = (await tx.select({ eventId: eventRegistration.eventId }).from(eventRegistration).where(eq(eventRegistration.contactId, r.id))).map((x) => x.eventId);
        await dropLinks(tx, 'contact', r.id);
        const [c] = await tx.delete(projectContact).where(eq(projectContact.id, r.id)).returning({ areaId: projectContact.areaId });
        await emitEvent(tx, { scope: scopeOf(p.id), workspaceId: p.workspaceId, type: 'people.changed', actorId: null, opId: null, entityId: r.id, payload: { id: r.id, removed: true }, area: c?.areaId ?? null });
        for (const e of new Set(events)) {
          const [ev] = await tx.select().from(projectEvent).where(eq(projectEvent.id, e));
          if (ev) await emitEvent(tx, { scope: scopeOf(p.id), workspaceId: p.workspaceId, type: 'event.changed', actorId: null, opId: null, entityId: ev.id, payload: eventDto(ev, (await seatsTx(tx, [ev.id])).get(ev.id)), area: ev.areaId });
        }
      });
      removed++;
    }
  }
  return removed;
}

/** Recheck separate people permission before operation replay as well as under the mutation lock. */
export async function authorizeAreaMove(ctx: PeopleCtx, id: string) {
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden('Das ist für deinen Zugang nicht freigegeben.');
  await requirePeople(db, ctx);
  const [row] = await db.select({ areaId: projectContact.areaId }).from(projectContact).where(and(eq(projectContact.workspaceId, ctx.workspaceId), eq(projectContact.projectId, ctx.projectId), eq(projectContact.id, id)));
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound();
}
export async function moveArea(ctx: PeopleCtx, id: string, input: { opId: string; expectedVersion: number; sourceAreaId: string | null; areaId: string | null }) {
  const { opId, ...request } = input;
  return runOperation<import('@werft/contracts').BusinessAreaMoveResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'people.area-move', request: { id, ...request } }, 200, async tx => {
    await requirePeople(tx, ctx);
    const row = await lockContact(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(contactDto(row));
    if (row.areaId !== input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const areaId = input.areaId;
    if (areaId) {
      const at = await areaOf(tx, 'area', areaId);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.');
    } else if (!ctxSees(ctx, null)) throw unprocessable('Diesen Bereich gibt es nicht mehr.');
    const [updated] = await tx.update(projectContact).set({ areaId, version: row.version + 1, updatedAt: new Date() }).where(eq(projectContact.id, id)).returning();
    await retagEvents(tx, ctx.projectId, [id], areaId, true);
    await emitPeople(tx, ctx, opId, id, areaId);
    await emitAccessChanged(tx, ctx, opId);
    return { items: [{ id, areaId, version: updated!.version }] };
  });
}
