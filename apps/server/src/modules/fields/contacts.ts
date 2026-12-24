import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { CustomFieldDto } from '@werft/contracts';
import { allowsContacts, allowsMembers, type PersonSource } from '@werft/domain';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { ctxSees, seesTool, stageOf, type Access } from '../access/service.js';
import { projectSettings, getProject } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * ADR 0238: Person field with source "Persons" or "both". A contact (person without account from the Persons
 * tool) is an ID like any field value in `task.fields`; at the same time, it is a role of participant in the
 * task (`link_role.field_id`, role name = field name). Both sides remain the same in the same transactions. The
 * name is visible to all those who see the task and have not voted people out (guests only express); contact
 * data only with personal data right.
 */
const { linkRole, projectContact, task, customField, projectMember } = schema;
type Ctx = ProjectCtx & { role?: string };

/** Can the person see names from contact fields? */
export const seesContactNames = (access: Access | undefined) => seesTool(access, 'people');

/** Can the person set a contact field or create a person (only name) for it? */
function assertCanSet(ctx: Ctx) {
  if (ctx.role === 'guest' || ctx.access?.guest) throw forbidden('Kontaktfelder füllen Mitglieder des Projekts.');
  if (!seesContactNames(ctx.access)) throw forbidden('Personen sind für dich in diesem Projekt nicht freigegeben.');
}

async function requirePeopleTool(q: Tx | typeof db, projectId: string) {
  const p = await getProject(q, projectId);
  if (!p || !(projectSettings(p).tools as string[]).includes('people')) throw unprocessable('Kontaktfelder brauchen das Werkzeug „Personen“ – schalte es zuerst zu.', { kind: ['ohne Personen'] });
}
export { requirePeopleTool };

/** Check value: contact in the project and visible to the person */
export async function checkContactValue(tx: Tx, ctx: Ctx, f: CustomFieldDto, raw: unknown): Promise<string> {
  if (typeof raw !== 'string') throw unprocessable(`„${f.name}“ erwartet eine Person.`, { [f.id]: ['ungültig'] });
  assertCanSet(ctx);
  const [c] = await tx.select({ id: projectContact.id, areaId: projectContact.areaId }).from(projectContact).where(and(eq(projectContact.projectId, ctx.projectId), eq(projectContact.id, raw)));
  if (!c || !ctxSees(ctx, c.areaId)) throw unprocessable('Diese Person gibt es in diesem Projekt nicht.', { [f.id]: ['unbekannt'] });
  return raw;
}

/** ADR 0239: Value of a field – individually or list (person field with multiple selection) */
export type FV = string | number | boolean | string[];
export const idsOf = (v: FV | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
/** List back to the stored value (empty = no value) */
export const valueOf = (ids: string[], multiple: boolean): FV | null => (!ids.length ? null : multiple ? ids : ids[0]!);

/**
 * Re-engage roles to the field value: remove roles from the task for contacts that are no longer in the field;
 * create new roles (a role of the same name is taken by hand).
 */
export async function syncContactRoles(tx: Tx, ctx: Ctx, opId: string, f: CustomFieldDto, taskId: string, taskArea: string | null, contactIds: string[]) {
  const existing = await tx.select({ id: linkRole.id, contactId: linkRole.contactId }).from(linkRole).where(and(eq(linkRole.projectId, ctx.projectId), eq(linkRole.fieldId, f.id), eq(linkRole.targetId, taskId)));
  const keep = new Set(contactIds);
  const gone = existing.filter((r) => !r.contactId || !keep.has(r.contactId)).map((r) => r.id);
  if (gone.length) await tx.delete(linkRole).where(inArray(linkRole.id, gone));
  const have = new Set(existing.map((r) => r.contactId));
  for (const contactId of contactIds) {
    if (have.has(contactId)) continue;
    const [c] = await tx.select({ areaId: projectContact.areaId }).from(projectContact).where(eq(projectContact.id, contactId));
    const [same] = await tx
      .select({ id: linkRole.id })
      .from(linkRole)
      .where(and(eq(linkRole.projectId, ctx.projectId), eq(linkRole.contactId, contactId), eq(linkRole.targetId, taskId), sql`lower(${linkRole.role}) = lower(${f.name})`));
    if (same) await tx.update(linkRole).set({ fieldId: f.id, updatedAt: new Date(), version: sql`${linkRole.version} + 1` }).where(eq(linkRole.id, same.id));
    else await tx.insert(linkRole).values({ id: randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, contactId, targetKind: 'task', targetId: taskId, role: f.name, fieldId: f.id, createdBy: ctx.actor.id });
    const { addLinkTx } = await import('../links/service.js');
    await addLinkTx(tx, ctx, opId, { kind: 'contact', id: contactId }, { kind: 'task', id: taskId }, [c?.areaId ?? null, taskArea]);
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: contactId, payload: { kind: 'contact', id: contactId }, area: c?.areaId ?? null });
  }
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: taskId, payload: { kind: 'task', id: taskId }, area: taskArea, task: taskId });
}

/** Which of the IDs are contacts of this project? */
export async function contactIdsOf(q: Tx | typeof db, projectId: string, ids: string[]): Promise<string[]> {
  const uuids = ids.filter((x) => /^[0-9a-f-]{36}$/.test(x));
  if (!uuids.length) return [];
  const rows = await q.select({ id: projectContact.id }).from(projectContact).where(and(eq(projectContact.projectId, projectId), inArray(projectContact.id, uuids)));
  const found = new Set(rows.map((r) => r.id));
  return ids.filter((x) => found.has(x));
}

/** Field renamed: Roles are called with */
export async function renameFieldRoles(tx: Tx, projectId: string, fieldId: string, name: string) {
  await tx.update(linkRole).set({ role: name, updatedAt: new Date() }).where(and(eq(linkRole.projectId, projectId), eq(linkRole.fieldId, fieldId)));
}

/**
 * Role or contact disappeared (participants removed, relationship resolved, contact deleted): take contacts
 * without a suitable field role from the values (remain members).
 */
export async function clearOrphanContactValues(tx: Tx, projectId: string): Promise<string[]> {
  const fields = (await tx.select({ id: customField.id, source: customField.source, multiple: customField.multiple }).from(customField).where(and(eq(customField.projectId, projectId), eq(customField.kind, 'person')))).filter((f) => allowsContacts(f.source));
  if (!fields.length) return [];
  const members = new Set((await tx.select({ u: projectMember.userId }).from(projectMember).where(eq(projectMember.projectId, projectId))).map((r) => r.u));
  const out = new Set<string>();
  for (const f of fields) {
    const rows = await tx.select({ id: task.id, fields: task.fields }).from(task).where(and(eq(task.projectId, projectId), sql`${task.fields} ? ${f.id}::text`));
    if (!rows.length) continue;
    const roles = await tx.select({ t: linkRole.targetId, c: linkRole.contactId }).from(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.fieldId, f.id)));
    const has = new Set(roles.map((r) => `${r.t}:${r.c}`));
    for (const r of rows) {
      const ids = idsOf(r.fields[f.id]);
      const keep = ids.filter((x) => members.has(x) || has.has(`${r.id}:${x}`));
      if (keep.length === ids.length) continue;
      const v = valueOf(keep, f.multiple);
      const next = { ...r.fields };
      if (v === null) delete next[f.id];
      else next[f.id] = v;
      await tx.update(task).set({ fields: next, version: sql`${task.version} + 1`, updatedAt: new Date() }).where(eq(task.id, r.id));
      out.add(r.id);
    }
  }
  return [...out];
}

/** Contact names for contact fields (display and selection) – name only, only visible areas */
export async function contactNames(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  if (!seesContactNames(ctx.access)) return [];
  const p = await getProject(db, ctx.projectId);
  if (!p || !(projectSettings(p).tools as string[]).includes('people')) return [];
  const rows = await db.select({ id: projectContact.id, name: projectContact.name, areaId: projectContact.areaId }).from(projectContact).where(eq(projectContact.projectId, ctx.projectId)).orderBy(asc(projectContact.name)).limit(2000);
  return rows.filter((r) => ctxSees(ctx, r.areaId)).map(({ id, name }) => ({ id, name }));
}

/** Create a person (name only) from a contact field – for members with “Edit”, never guests */
export async function createNamedContact(ctx: Ctx, input: { opId: string; id: string; name: string; areaId: string | null }) {
  const { opId, ...request } = input;
  return runOperation<{ id: string; name: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'people.named', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    assertCanSet(ctx);
    if (stageOf(ctx.access) !== 'edit') throw forbidden('Dafür brauchst du „Bearbeiten“ in diesem Projekt.');
    await requirePeopleTool(tx, ctx.projectId);
    if (input.areaId) {
      const [a] = await tx.select({ id: schema.area.id }).from(schema.area).where(and(eq(schema.area.projectId, ctx.projectId), eq(schema.area.id, input.areaId)));
      if (!a || !ctxSees(ctx, input.areaId)) throw notFound('Diesen Bereich gibt es nicht.');
    } else if (!ctxSees(ctx, null)) throw notFound();
    const [dup] = await tx.select({ id: projectContact.id }).from(projectContact).where(eq(projectContact.id, input.id));
    if (dup) throw unprocessable('Diese Person gibt es schon.');
    await tx.insert(projectContact).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId: input.areaId, name: input.name.trim(), createdBy: ctx.actor.id });
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'people.changed', actorId: ctx.actor.id, opId, entityId: input.id, payload: { id: input.id }, area: input.areaId });
    return { id: input.id, name: input.name.trim() };
  });
}

/** Contact is deleted: his field roles go with (Cascade), values empty */
export async function dropContactValues(tx: Tx, projectId: string, contactIds: string[]) {
  if (!contactIds.length) return [];
  await tx.delete(linkRole).where(and(eq(linkRole.projectId, projectId), inArray(linkRole.contactId, contactIds), sql`${linkRole.fieldId} is not null`));
  return clearOrphanContactValues(tx, projectId);
}

/** Recurring task: the next issue starts without people without an account (host or similar dial per event) */
export async function withoutContactValues(tx: Tx, projectId: string, values: Record<string, FV> | null): Promise<Record<string, FV>> {
  if (!values || !Object.keys(values).length) return values ?? {};
  const fields = (await tx.select({ id: customField.id, source: customField.source, multiple: customField.multiple }).from(customField).where(and(eq(customField.projectId, projectId), eq(customField.kind, 'person')))).filter((f) => allowsContacts(f.source));
  const out: Record<string, FV> = { ...values };
  for (const f of fields) {
    if (out[f.id] === undefined) continue;
    const ids = idsOf(out[f.id]);
    const contacts = new Set(await contactIdsOf(tx, projectId, ids));
    const v = valueOf(ids.filter((x) => !contacts.has(x)), f.multiple);
    if (v === null) delete out[f.id];
    else out[f.id] = v;
  }
  return out;
}


/** Is the value a member of this project? */
export async function isProjectMember(q: Tx | typeof db, projectId: string, v: unknown): Promise<boolean> {
  if (typeof v !== 'string') return false;
  const [m] = await q.select({ u: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, v)));
  return !!m;
}

/** Source or multiple selection changed: adjust values that no longer fit (contacts including role or members) */
export async function dropUnfitPersonValues(tx: Tx, projectId: string, fieldId: string, source: PersonSource | null, multiple: boolean) {
  const members = new Set((await tx.select({ u: projectMember.userId }).from(projectMember).where(eq(projectMember.projectId, projectId))).map((r) => r.u));
  const rows = await tx.select({ id: task.id, fields: task.fields }).from(task).where(and(eq(task.projectId, projectId), sql`${task.fields} ? ${fieldId}::text`));
  for (const r of rows) {
    const ids = idsOf(r.fields[fieldId]);
    let keep = ids.filter((x) => (members.has(x) ? allowsMembers(source) : allowsContacts(source)));
    if (!multiple) keep = keep.slice(0, 1);
    const v = valueOf(keep, multiple);
    if (JSON.stringify(v) === JSON.stringify(r.fields[fieldId])) continue;
    const next = { ...r.fields };
    if (v === null) delete next[fieldId];
    else next[fieldId] = v;
    await tx.update(task).set({ fields: next, version: sql`${task.version} + 1` }).where(eq(task.id, r.id));
  }
  // Remove field rollers whose contact is no longer in value
  const roles = await tx.select({ id: linkRole.id, t: linkRole.targetId, c: linkRole.contactId }).from(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.fieldId, fieldId)));
  if (!roles.length) return;
  const now = new Map((await tx.select({ id: task.id, fields: task.fields }).from(task).where(and(eq(task.projectId, projectId), inArray(task.id, [...new Set(roles.map((r) => r.t))])))).map((r) => [r.id, new Set(idsOf(r.fields[fieldId]))]));
  const gone = roles.filter((r) => !r.c || !now.get(r.t)?.has(r.c)).map((r) => r.id);
  if (gone.length) await tx.delete(linkRole).where(inArray(linkRole.id, gone));
}
