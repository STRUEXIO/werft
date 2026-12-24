import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { LinkKind, LinkRoleDto, RoleTargetKind } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { seesPeople } from '../people/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { addLinkTx, checkRef } from './service.js';
import { clearOrphanContactValues } from '../fields/contacts.js';
import { emitAccessChanged } from '../access/service.js';

/**
 * ADR 0135 (Briefing Paket D): Kontextrollen an Personenbeziehungen. Jede Änderung über Vertrag, Rechteprüfung,
 * Operation (Wiederholung) und Ereignis; Versionskonflikte liefern den aktuellen Stand. Wer Personendaten nicht sehen
 * darf oder eines der Enden nicht sieht, erfährt von der Rolle nichts (404 wie unbekannt). Rollen erzeugen nie Konto,
 * Einladung oder Zugriff.
 */
type Q = Tx | typeof db;
type Ctx = ProjectCtx & { role: string };
const { linkRole } = schema;

export const toRoleDto = (r: typeof linkRole.$inferSelect): LinkRoleDto => ({ id: r.id, contactId: r.contactId, target: { kind: r.targetKind, id: r.targetId }, role: r.role, contribution: r.contribution, version: r.version });

async function guard(tx: Tx, ctx: Ctx, contactId: string | null, target: { kind: RoleTargetKind; id: string }) {
  if (ctx.role === 'guest') throw forbidden();
  if (!(await seesPeople(tx, ctx))) throw notFound();
  const t = await checkRef(tx, ctx, target);
  const c = contactId ? await checkRef(tx, ctx, { kind: 'contact', id: contactId }) : null;
  return { targetArea: t.areaId as string | null, contactArea: (c?.areaId ?? null) as string | null };
}

async function duplicate(tx: Tx, projectId: string, contactId: string | null, targetId: string, role: string, except?: string) {
  if (!contactId) return false;
  const [hit] = await tx
    .select({ id: linkRole.id })
    .from(linkRole)
    .where(and(eq(linkRole.projectId, projectId), eq(linkRole.contactId, contactId), eq(linkRole.targetId, targetId), sql`lower(${linkRole.role}) = lower(${role})`, except ? sql`${linkRole.id} <> ${except}` : undefined));
  return !!hit;
}

async function emitBoth(tx: Tx, ctx: Ctx, opId: string, contactId: string | null, target: { kind: RoleTargetKind; id: string }, areas: { targetArea: string | null; contactArea: string | null }) {
  const ends: [{ kind: LinkKind; id: string }, string | null][] = [[target, areas.targetArea]];
  if (contactId) ends.push([{ kind: 'contact', id: contactId }, areas.contactArea]);
  for (const [r, area] of ends)
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { kind: r.kind, id: r.id }, area, task: r.kind === 'task' ? r.id : null });
}

export async function createRole(ctx: Ctx, input: { opId: string; id: string; contactId: string | null; target: { kind: RoleTargetKind; id: string }; role: string; contribution?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<LinkRoleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'linkrole.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const areas = await guard(tx, ctx, input.contactId, input.target);
    if (await duplicate(tx, ctx.projectId, input.contactId, input.target.id, input.role)) throw unprocessable('Diese Rolle hat die Person hier schon.', { role: ['doppelt'] });
    const [row] = await tx
      .insert(linkRole)
      .values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, contactId: input.contactId, targetKind: input.target.kind, targetId: input.target.id, role: input.role, contribution: input.contribution?.trim() || null, createdBy: ctx.actor.id })
      .returning();
    // die Beziehung selbst (Ansprechperson) entsteht mit – ohne Rolle bleibt sie bestehen
    if (input.contactId) await addLinkTx(tx, ctx, opId, { kind: 'contact', id: input.contactId }, input.target, [areas.contactArea, areas.targetArea]);
    await emitBoth(tx, ctx, opId, input.contactId, input.target, areas);
    return toRoleDto(row!);
  });
}

async function load(tx: Tx, ctx: Ctx, id: string) {
  const [row] = await tx.select().from(linkRole).where(and(eq(linkRole.id, id), eq(linkRole.projectId, ctx.projectId))).for('update');
  if (!row) throw notFound();
  return row;
}

export async function updateRole(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number; patch: { role?: string; contribution?: string | null; contactId?: string } }) {
  const { opId, ...request } = input;
  return runOperation<LinkRoleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'linkrole.update', request: { projectId: ctx.projectId, id, ...request } }, 200, async (tx) => {
    const row = await load(tx, ctx, id);
    const target = { kind: row.targetKind, id: row.targetId };
    // offene Rolle einer Person zuordnen (Vorlage → echte Beteiligung); eine zugeordnete Rolle wechselt die Person nicht
    const contactId = input.patch.contactId ?? row.contactId;
    if (input.patch.contactId && row.contactId && input.patch.contactId !== row.contactId) throw unprocessable('Die Rolle gehört schon zu einer Person – für eine andere Person bitte eine eigene Rolle anlegen.');
    const areas = await guard(tx, ctx, contactId, target);
    if (row.version !== input.expectedVersion) throw versionConflict(toRoleDto(row));
    const role = input.patch.role ?? row.role;
    // ADR 0238: Rolle eines Kontaktfelds heißt wie das Feld
    if (row.fieldId && role !== row.role) throw unprocessable('Diese Rolle gehört zu einem Kontaktfeld – benenne das Feld um oder leere es.', { role: ['Feld'] });
    if (await duplicate(tx, ctx.projectId, contactId, row.targetId, role, row.id)) throw unprocessable('Diese Rolle hat die Person hier schon.', { role: ['doppelt'] });
    const contribution = input.patch.contribution === undefined ? row.contribution : input.patch.contribution?.trim() || null;
    const [next] = await tx.update(linkRole).set({ role, contribution, contactId, version: row.version + 1, updatedAt: new Date() }).where(eq(linkRole.id, row.id)).returning();
    if (contactId && !row.contactId) await addLinkTx(tx, ctx, opId, { kind: 'contact', id: contactId }, target, [areas.contactArea, areas.targetArea]);
    await emitBoth(tx, ctx, opId, contactId, target, areas);
    return toRoleDto(next!);
  });
}

export async function deleteRole(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ deleted: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'linkrole.delete', request: { projectId: ctx.projectId, id } }, 200, async (tx) => {
    const row = await load(tx, ctx, id);
    const target = { kind: row.targetKind, id: row.targetId };
    const areas = await guard(tx, ctx, row.contactId, target);
    await tx.delete(linkRole).where(eq(linkRole.id, row.id));
    await emitBoth(tx, ctx, opId, row.contactId, target, areas);
    // ADR 0238: Rolle eines Kontaktfelds entfernt → Feldwert leer
    if (row.fieldId && (await clearOrphanContactValues(tx, ctx.projectId)).length) await emitAccessChanged(tx, ctx, opId);
    return { deleted: true as const };
  });
}

/** Rollen zu den Enden einer Liste verknüpfter Inhalte (aus Sicht des Kontakts bzw. des Anlasses) */
export async function rolesFor(q: Q, projectId: string, self: { kind: LinkKind; id: string }, others: string[]): Promise<Map<string, LinkRoleDto[]>> {
  const out = new Map<string, LinkRoleDto[]>();
  if (!others.length) return out;
  const rows =
    self.kind === 'contact'
      ? await q.select().from(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.contactId, self.id), inArray(linkRole.targetId, others)))
      : await q.select().from(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.targetId, self.id), inArray(linkRole.contactId, others)));
  for (const r of rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const k = self.kind === 'contact' ? r.targetId : r.contactId!;
    out.set(k, [...(out.get(k) ?? []), toRoleDto(r)]);
  }
  return out;
}

/** Offene Rollen eines Anlasses (noch keiner Person zugeordnet) */
export async function openRoles(q: Q, projectId: string, targetId: string): Promise<LinkRoleDto[]> {
  const rows = await q.select().from(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.targetId, targetId), isNull(linkRole.contactId))).orderBy(linkRole.createdAt);
  return rows.map(toRoleDto);
}

/** Beziehung Kontakt ↔ Anlass gelöst: ihre Rollen gehen mit (offene Rollen bleiben) */
export async function dropPairRoles(tx: Tx, projectId: string, contactId: string, targetId: string) {
  const gone = await tx.delete(linkRole).where(and(eq(linkRole.projectId, projectId), eq(linkRole.contactId, contactId), eq(linkRole.targetId, targetId))).returning({ fieldId: linkRole.fieldId });
  // ADR 0238: Beziehung gelöst → Kontaktfeld leer
  if (gone.some((r) => r.fieldId)) await clearOrphanContactValues(tx, projectId);
}
