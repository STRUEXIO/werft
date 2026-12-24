import { requirePolicy } from '../policies/rules.js';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { GuestDto, GuestInvitationDto, GuestsDto, HeldGuestDto, InviteGuestResultDto } from '@werft/contracts';
import { isLinkGuestEmail, LINK_GUEST_DOMAIN, normalizeGuestTools, todayIn, type GuestAccess } from '@werft/domain';
import { config } from '../../app/config.js';
import type { GuestHoldSnapshot } from './schema.js';
import type { SessionUser } from '../../app/context.js';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { emitAccessChanged, visibleAreas } from '../access/service.js';
import { membership as workspaceMembership } from '../workspaces/repository.js';
import * as workspaces from '../workspaces/service.js';
import { userByEmail } from '../workspaces/repository.js';
import * as repo from './repository.js';

/**
 * Gäste (P15, ADR 0018). Die Projektleitung lädt per E-Mail ein – auf das ganze Projekt oder einzelne Bereiche
 * (samt Unterbereichen) – mit der Stufe Ansehen, Kommentieren oder Bearbeiten. Gäste sind Workspace-Mitglieder
 * mit der Rolle `guest` und Projektmitglieder mit der Rolle `guest`; ihre Sicht berechnet `accessFor`.
 */

const { projectMember, projectGrant, taskGrant, task, area, user, guestHold, calendarFeed } = schema;
const today = () => todayIn(config.timeZone);
type Q = Tx | typeof db;
type Ctx = { actor: SessionUser; workspaceId: string; projectId: string };
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

export async function guestDto(q: Q, projectId: string, userId: string): Promise<GuestDto | null> {
  const [m] = await q
    .select({
      userId: projectMember.userId,
      name: user.name,
      email: user.email,
      access: projectMember.guestAccess,
      whole: projectMember.guestWhole,
      only: projectMember.guestOnlyAssigned,
      created: projectMember.scopeCreated,
      material: projectMember.scopeMaterial,
      tools: projectMember.guestTools,
      until: projectMember.guestUntil,
      version: projectMember.version,
    })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId), eq(projectMember.role, 'guest')));
  if (!m) return null;
  const grants = await q.select({ areaId: projectGrant.areaId }).from(projectGrant).where(and(eq(projectGrant.projectId, projectId), eq(projectGrant.userId, userId)));
  const tasks = await q
    .select({ id: task.id, title: task.title })
    .from(taskGrant)
    .innerJoin(task, eq(task.id, taskGrant.taskId))
    .where(and(eq(taskGrant.projectId, projectId), eq(taskGrant.userId, userId), isNull(task.archivedAt)))
    .orderBy(asc(task.title));
  return { userId: m.userId, name: m.name, email: m.email, access: m.access ?? 'view', wholeProject: m.whole, areaIds: grants.map((g) => g.areaId), tasks, onlyAssigned: m.only, ownCreated: m.created, material: m.material, tools: normalizeGuestTools(m.tools), until: m.until ?? null, version: m.version };
}

/** Gäste und offene Gast-Einladungen eines Projekts (für die Projektleitung) */
export async function guests(projectId: string, workspaceId: string): Promise<GuestsDto> {
  const rows = await db
    .select({ userId: projectMember.userId })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    // N01: Linkgäste stehen beim jeweiligen Projektlink (Teilen), nicht in der Gästeliste
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'guest'), sql`${user.email} not like ${`%@${LINK_GUEST_DOMAIN}`}`))
    .orderBy(asc(user.name));
  const list: GuestDto[] = [];
  for (const r of rows) list.push((await guestDto(db, projectId, r.userId))!);
  const invitations: GuestInvitationDto[] = (await workspaces.openGuestInvitations(db, workspaceId, projectId)).map(({ row, entry }) => ({
    id: row.id,
    email: row.email,
    access: entry.access,
    wholeProject: entry.wholeProject,
    areaIds: entry.areaIds,
    taskIds: entry.taskIds ?? [],
    onlyAssigned: entry.onlyAssigned ?? false,
    ownCreated: entry.ownCreated ?? entry.onlyAssigned ?? false,
    material: entry.material ?? true,
    tools: normalizeGuestTools(entry.tools),
    until: entry.until ?? null,
    expiresAt: row.expiresAt.toISOString(),
  }));
  return { guests: list, invitations, held: await heldGuests(db, projectId) };
}

/** Freigegebene Bereiche müssen im Projekt existieren; doppelte entfallen */
export async function checkAreas(q: Q, projectId: string, areaIds: string[]): Promise<string[]> {
  const ids = [...new Set(areaIds)];
  if (!ids.length) return [];
  const found = await q.select({ id: area.id }).from(area).where(and(eq(area.projectId, projectId), inArray(area.id, ids)));
  if (found.length !== ids.length) throw unprocessable('Diesen Bereich gibt es in diesem Projekt nicht.', { areaIds: ['unbekannt'] });
  return ids;
}

/** P21: freigegebene Aufgaben müssen im Projekt liegen, dürfen nicht gelöscht und nicht „nur fürs Team“ sein */
async function checkTasks(q: Q, projectId: string, taskIds: string[]): Promise<string[]> {
  const ids = [...new Set(taskIds)];
  if (!ids.length) return [];
  const rows = await q.select({ id: task.id, areaId: task.areaId }).from(task).where(and(eq(task.projectId, projectId), inArray(task.id, ids), isNull(task.archivedAt)));
  if (rows.length !== ids.length) throw unprocessable('Diese Aufgabe gibt es in diesem Projekt nicht.', { taskIds: ['unbekannt'] });
  const areas = await q.select({ id: area.id, parentId: area.parentId, visibility: area.visibility }).from(area).where(eq(area.projectId, projectId));
  const open = visibleAreas(areas, new Set());
  if (rows.some((r) => r.areaId && !open.has(r.areaId))) throw unprocessable('Aufgaben aus Bereichen „nur fürs Team“ lassen sich nicht für Gäste freigeben.', { taskIds: ['nur Team'] });
  return ids;
}

async function setTaskGrants(tx: Tx, projectId: string, userId: string, taskIds: string[]) {
  await tx.delete(taskGrant).where(and(eq(taskGrant.projectId, projectId), eq(taskGrant.userId, userId)));
  if (taskIds.length) await tx.insert(taskGrant).values(taskIds.map((taskId) => ({ projectId, userId, taskId })));
}

export async function setGrants(tx: Tx, projectId: string, userId: string, areaIds: string[]) {
  await tx.delete(projectGrant).where(and(eq(projectGrant.projectId, projectId), eq(projectGrant.userId, userId)));
  if (areaIds.length) await tx.insert(projectGrant).values(areaIds.map((areaId) => ({ projectId, userId, areaId })));
}

/** Freigabe eines Gastes für ein Projekt (Einladung, Beitritt) */
export type GuestEntry = { projectId: string; access: GuestAccess; wholeProject: boolean; areaIds: string[]; taskIds?: string[]; onlyAssigned?: boolean; ownCreated?: boolean; material?: boolean; tools?: string[] | null; until?: string | null };

/** Gast tritt einem Projekt bei (aus einer angenommenen Einladung oder direkt, wenn schon Gast im Workspace) */
export async function joinAsGuest(
  tx: Tx,
  workspaceId: string,
  userId: string,
  entry: GuestEntry,
  actorId = userId,
  opId: string | null = null,
) {
  const p = await repo.getProject(tx, entry.projectId);
  if (!p || p.workspaceId !== workspaceId || p.archivedAt) return;
  if (await repo.membership(tx, entry.projectId, userId)) return; // schon dabei – nie herabstufen
  // W10: während der Notfallsperre entsteht kein aktiver Zugang – er ruht und kommt erst beim Entsperren
  if (p.settings?.externalLock) {
    const snapshot: GuestHoldSnapshot = { access: entry.access, wholeProject: entry.wholeProject, onlyAssigned: entry.onlyAssigned ?? false, ownCreated: entry.ownCreated ?? entry.onlyAssigned ?? false, material: entry.material ?? true, tools: normalizeGuestTools(entry.tools), until: entry.until ?? null, areaIds: entry.areaIds, taskIds: entry.taskIds ?? [], feed: null, since: new Date().toISOString() };
    await tx.insert(guestHold).values({ workspaceId, projectId: entry.projectId, userId, reason: 'lock', snapshot, heldBy: actorId }).onConflictDoNothing();
    return;
  }
  // Bereiche, die es inzwischen nicht mehr gibt, entfallen (nie mehr als freigegeben)
  const existing = entry.areaIds.length
    ? (await tx.select({ id: area.id }).from(area).where(and(eq(area.projectId, entry.projectId), inArray(area.id, entry.areaIds)))).map((r) => r.id)
    : [];
  await tx.insert(projectMember).values({ workspaceId, projectId: entry.projectId, userId, role: 'guest', guestAccess: entry.access, guestWhole: entry.wholeProject, guestOnlyAssigned: entry.onlyAssigned ?? false, scopeCreated: entry.ownCreated ?? entry.onlyAssigned ?? false, scopeMaterial: entry.material ?? true, guestTools: normalizeGuestTools(entry.tools), guestUntil: entry.until ?? null });
  await setGrants(tx, entry.projectId, userId, existing);
  // Aufgaben, die es inzwischen nicht mehr gibt (oder die verborgen wurden), entfallen
  if (entry.taskIds?.length) {
    const keep: string[] = [];
    for (const id of entry.taskIds) if ((await checkTasks(tx, entry.projectId, [id]).catch(() => [])).length) keep.push(id);
    await setTaskGrants(tx, entry.projectId, userId, keep);
  }
  // früher schon einmal hier gewesen: kein „ehemals“ mehr
  await tx.delete(schema.formerMember).where(and(eq(schema.formerMember.projectId, entry.projectId), eq(schema.formerMember.userId, userId)));
  const dto = (await repo.getMemberDto(tx, entry.projectId, userId))!;
  await emitEvent(tx, { scope: scopeOf(entry.projectId), workspaceId, type: 'project.member.changed', actorId, opId, entityId: userId, payload: dto });
  await notifyMeChanged(tx, userId);
}
workspaces.onGuestJoins((tx, workspaceId, userId, entry) => joinAsGuest(tx, workspaceId, userId, entry));

/**
 * Einladen: bestehende Gäste des Workspaces kommen sofort dazu; Mitglieder des Workspaces sind keine Gäste (über
 * „Mitglieder“ hinzufügen); alle anderen bekommen eine Einladung per E-Mail.
 */
export async function inviteGuest(
  ctx: Ctx,
  projectName: string,
  input: { opId: string; email: string; access: GuestAccess; wholeProject: boolean; areaIds: string[]; taskIds: string[]; onlyAssigned: boolean; ownCreated: boolean; material: boolean; tools: string[] | null; until: string | null },
) {
  await requirePolicy(ctx.workspaceId, 'guests');
  const { opId, ...request } = input;
  return runOperation<InviteGuestResultDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.guest.invite', request: { projectId: ctx.projectId, ...request } },
    201,
    async (tx) => {
      const email = input.email.toLowerCase();
      if (input.until && input.until < today()) throw unprocessable('Das Ende des Zugangs liegt in der Vergangenheit.', { until: ['vergangen'] });
      const areaIds = input.wholeProject ? [] : await checkAreas(tx, ctx.projectId, input.areaIds);
      const taskIds = await checkTasks(tx, ctx.projectId, input.taskIds);
      const entry = { projectId: ctx.projectId, access: input.access, wholeProject: input.wholeProject, areaIds, taskIds, onlyAssigned: input.onlyAssigned, ownCreated: input.ownCreated, material: input.material, tools: normalizeGuestTools(input.tools), until: input.until };
      const existing = await userByEmail(tx, email);
      if (existing) {
        const wm = await workspaceMembership(tx, ctx.workspaceId, existing.id);
        if (wm && wm.role !== 'guest') throw unprocessable('Diese Person ist Mitglied des Workspaces – füge sie über „Mitglieder“ hinzu.', { email: ['Mitglied'] });
        if (await repo.membership(tx, ctx.projectId, existing.id)) throw unprocessable('Diese Person ist bereits im Projekt.', { email: ['im Projekt'] });
        if (wm && !wm.suspended) {
          await joinAsGuest(tx, ctx.workspaceId, existing.id, entry, ctx.actor.id, opId);
          return { guest: (await guestDto(tx, ctx.projectId, existing.id))! };
        }
        if (wm?.suspended) throw unprocessable('Diese Person ist im Workspace gesperrt.', { email: ['gesperrt'] });
      }
      const r = await workspaces.inviteGuest(tx, ctx.workspaceId, email, entry, ctx.actor, opId, projectName);
      return {
        invitation: { id: r.invitation.id, email, access: entry.access, wholeProject: entry.wholeProject, areaIds, taskIds, onlyAssigned: input.onlyAssigned, ownCreated: input.ownCreated, material: input.material, tools: entry.tools, until: input.until, expiresAt: r.invitation.expiresAt },
        acceptUrl: r.acceptUrl,
      };
    },
    ({ acceptUrl: _secret, ...rest }) => rest,
  );
}

/** Stufe oder Freigabe ändern – wirkt sofort (Verbindungen des Gastes rechnen neu) */
export async function updateGuest(
  ctx: Ctx,
  userId: string,
  input: { opId: string; expectedVersion: number; patch: { access?: GuestAccess; wholeProject?: boolean; areaIds?: string[]; taskIds?: string[]; onlyAssigned?: boolean; ownCreated?: boolean; material?: boolean; tools?: string[] | null; until?: string | null } },
) {
  const { opId, ...request } = input;
  return runOperation<GuestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.guest.update', request: { projectId: ctx.projectId, userId, ...request } }, 200, async (tx) => {
    const [m] = await tx
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId), eq(projectMember.role, 'guest')))
      .for('update');
    if (!m) throw notFound('Diesen Gast gibt es in diesem Projekt nicht.');
    if (m.version !== input.expectedVersion) throw versionConflict(await guestDto(tx, ctx.projectId, userId));
    if (input.patch.until && input.patch.until < today()) throw unprocessable('Das Ende des Zugangs liegt in der Vergangenheit.', { until: ['vergangen'] });
    // ADR 0237: über einen Projektlink (ohne geprüfte Identität) nie Personen und Eingang
    if (input.patch.tools?.some((x) => x === 'people' || x === 'intake')) {
      const [u] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
      if (u && isLinkGuestEmail(u.email)) throw unprocessable('Personen und Eingang lassen sich nicht über einen Projektlink freigeben.', { tools: ['Projektlink'] });
    }
    const whole = input.patch.wholeProject ?? m.guestWhole;
    const before = (await guestDto(tx, ctx.projectId, userId))!;
    const areaIds = whole ? [] : input.patch.areaIds !== undefined ? await checkAreas(tx, ctx.projectId, input.patch.areaIds) : before.areaIds;
    const taskIds = input.patch.taskIds !== undefined ? await checkTasks(tx, ctx.projectId, input.patch.taskIds) : before.tasks.map((x) => x.id);
    if (!whole && !areaIds.length && !taskIds.length) throw unprocessable('Bitte das ganze Projekt, mindestens einen Bereich oder eine Aufgabe freigeben.', { areaIds: ['leer'] });
    if (input.patch.areaIds !== undefined || input.patch.wholeProject !== undefined) await setGrants(tx, ctx.projectId, userId, areaIds);
    if (input.patch.taskIds !== undefined) await setTaskGrants(tx, ctx.projectId, userId, taskIds);
    await tx
      .update(projectMember)
      .set({ guestAccess: input.patch.access ?? m.guestAccess, guestWhole: whole, guestOnlyAssigned: input.patch.onlyAssigned ?? m.guestOnlyAssigned, scopeCreated: input.patch.ownCreated ?? m.scopeCreated, scopeMaterial: input.patch.material ?? m.scopeMaterial, guestTools: input.patch.tools !== undefined ? normalizeGuestTools(input.patch.tools) : m.guestTools, guestUntil: input.patch.until !== undefined ? input.patch.until : m.guestUntil, version: m.version + 1 })
      .where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId)));
    const member = (await repo.getMemberDto(tx, ctx.projectId, userId))!;
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'project.member.changed', actorId: ctx.actor.id, opId, entityId: userId, payload: member });
    await emitAccessChanged(tx, ctx, opId);
    await notifyMeChanged(tx, userId);
    return (await guestDto(tx, ctx.projectId, userId))!;
  });
}

/** Offene Einladung für dieses Projekt zurückziehen */
export async function withdrawInvitation(ctx: Ctx, invitationId: string, opId: string) {
  return runOperation<{ withdrawn: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.guest.withdraw', request: { projectId: ctx.projectId, invitationId } }, 200, async (tx) => {
    await workspaces.withdrawGuestInvitation(tx, ctx.workspaceId, invitationId, ctx.projectId, ctx.actor.id, opId);
    return { withdrawn: true as const };
  });
}

/** P21: eine Aufgabe für einen Gast freigeben oder entziehen (aus den Aufgabendetails); wirkt sofort */
export async function grantTask(ctx: Ctx, userId: string, taskId: string, input: { opId: string; on: boolean }) {
  const { opId, on } = input;
  return runOperation<GuestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.guest.task', request: { projectId: ctx.projectId, userId, taskId, on } }, 200, async (tx) => {
    const [m] = await tx
      .select()
      .from(projectMember)
      .where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId), eq(projectMember.role, 'guest')))
      .for('update');
    if (!m) throw notFound('Diesen Gast gibt es in diesem Projekt nicht.');
    if (on) {
      await checkTasks(tx, ctx.projectId, [taskId]);
      await tx.insert(taskGrant).values({ projectId: ctx.projectId, userId, taskId }).onConflictDoNothing();
    } else {
      await tx.delete(taskGrant).where(and(eq(taskGrant.projectId, ctx.projectId), eq(taskGrant.userId, userId), eq(taskGrant.taskId, taskId)));
      const left = await guestDto(tx, ctx.projectId, userId);
      if (!m.guestWhole && !left!.areaIds.length && !left!.tasks.length) throw unprocessable('Das war die letzte Freigabe – entferne den Gast stattdessen.', { taskIds: ['leer'] });
    }
    await tx.update(projectMember).set({ version: m.version + 1 }).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId)));
    const member = (await repo.getMemberDto(tx, ctx.projectId, userId))!;
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'project.member.changed', actorId: ctx.actor.id, opId, entityId: userId, payload: member });
    await emitAccessChanged(tx, ctx, opId);
    await notifyMeChanged(tx, userId);
    return (await guestDto(tx, ctx.projectId, userId))!;
  });
}

/* ---------- W10: ruhende Zugänge (Ablauf, Notfallsperre) ---------- */

/** Abgelaufene bzw. gesperrte Zugänge eines Projekts (für die Projektleitung) */
export async function heldGuests(q: Q, projectId: string): Promise<HeldGuestDto[]> {
  const rows = await q
    .select({ h: guestHold, name: user.name, email: user.email })
    .from(guestHold)
    .innerJoin(user, eq(user.id, guestHold.userId))
    .where(eq(guestHold.projectId, projectId))
    .orderBy(asc(user.name));
  // N01: Linkgäste stehen beim jeweiligen Projektlink, nicht hier
  return rows.filter((r) => !isLinkGuestEmail(r.email)).map((r) => ({ userId: r.h.userId, name: r.name, email: r.email, reason: r.h.reason, access: r.h.snapshot.access, wholeProject: r.h.snapshot.wholeProject, until: r.h.snapshot.until, heldAt: r.h.heldAt.toISOString() }));
}

/**
 * Gastzugang ruhen lassen: Schnappschuss (Stufe, Umfang, Freigaben, Kalender-Abo) sichern, Mitgliedschaft entfernen.
 * Dadurch sieht jeder Leseweg (Lobby, Suche, Mein Tag, Live, Seiten-Räume) den Zugang sofort nicht mehr. Zuweisungen
 * bleiben stehen – beim Wiederherstellen ist alles wie vorher.
 */
export async function holdGuest(tx: Tx, projectId: string, userId: string, reason: 'expired' | 'lock' | 'links', actorId: string | null, opId: string | null) {
  const [m] = await tx.select().from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId), eq(projectMember.role, 'guest'))).for('update');
  if (!m) return false;
  const areaIds = (await tx.select({ id: projectGrant.areaId }).from(projectGrant).where(and(eq(projectGrant.projectId, projectId), eq(projectGrant.userId, userId)))).map((r) => r.id);
  const taskIds = (await tx.select({ id: taskGrant.taskId }).from(taskGrant).where(and(eq(taskGrant.projectId, projectId), eq(taskGrant.userId, userId)))).map((r) => r.id);
  const [feed] = await tx.select().from(calendarFeed).where(and(eq(calendarFeed.projectId, projectId), eq(calendarFeed.userId, userId)));
  const snapshot: GuestHoldSnapshot = {
    access: m.guestAccess ?? 'view',
    wholeProject: m.guestWhole,
    onlyAssigned: m.guestOnlyAssigned,
    ownCreated: m.scopeCreated,
    material: m.scopeMaterial,
    tools: normalizeGuestTools(m.guestTools),
    until: m.guestUntil,
    areaIds,
    taskIds,
    feed: feed ? { id: feed.id, tokenHash: feed.tokenHash, createdAt: feed.createdAt.toISOString() } : null,
    since: m.createdAt.toISOString(),
  };
  await tx
    .insert(guestHold)
    .values({ workspaceId: m.workspaceId, projectId, userId, reason, snapshot, heldBy: actorId })
    .onConflictDoUpdate({ target: [guestHold.projectId, guestHold.userId], set: { reason, snapshot, heldBy: actorId, heldAt: new Date() } });
  const [who] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId));
  await tx
    .insert(schema.formerMember)
    .values({ projectId, userId, name: who?.name ?? '', guest: true })
    .onConflictDoUpdate({ target: [schema.formerMember.projectId, schema.formerMember.userId], set: { guest: true, leftAt: new Date() } });
  await tx.delete(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: m.workspaceId, type: 'project.member.removed', actorId, opId, entityId: userId });
  await notifyMeChanged(tx, userId);
  return true;
}

/**
 * Ruhenden Zugang wiederherstellen (Verlängern nach Ablauf, Entsperren). Gibt false zurück, wenn es nichts
 * wiederherzustellen gibt oder die Person nicht mehr aktiv im Workspace ist.
 */
export async function restoreGuest(tx: Tx, projectId: string, userId: string, opts: { until?: string | null; reason?: 'expired' | 'lock' | 'links' }, actorId: string | null, opId: string | null) {
  const [h] = await tx.select().from(guestHold).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId))).for('update');
  if (!h || (opts.reason && h.reason !== opts.reason)) return false;
  // Abnahme 0.63: Linkgäste bleiben ruhend, solange „Teilen per Link“ aus ist (z. B. beim Entsperren) – dann mit Grund `links`
  if (h.reason !== 'links') {
    const [lg] = await tx.select({ userId: schema.linkGuest.userId }).from(schema.linkGuest).where(eq(schema.linkGuest.userId, userId));
    const p = lg ? await repo.getProject(tx, projectId) : null;
    if (p && repo.projectSettings(p).sharing === 'off') {
      await tx.update(guestHold).set({ reason: 'links' }).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId)));
      return false;
    }
  }
  const wm = await workspaceMembership(tx, h.workspaceId, userId);
  if (!wm || wm.suspended || (await repo.membership(tx, projectId, userId))) {
    await tx.delete(guestHold).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId)));
    return false;
  }
  const until = opts.until !== undefined ? opts.until : h.snapshot.until;
  if (until && until < today()) {
    // während der Sperre abgelaufen: ruht weiter – als abgelaufen (Verlängern möglich)
    await tx.update(guestHold).set({ reason: 'expired' }).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId)));
    return false;
  }
  await tx.delete(guestHold).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId)));
  const snap = h.snapshot;
  await tx.insert(projectMember).values({ workspaceId: h.workspaceId, projectId, userId, role: 'guest', guestAccess: snap.access, guestWhole: snap.wholeProject, guestOnlyAssigned: snap.onlyAssigned, scopeCreated: snap.ownCreated ?? snap.onlyAssigned, scopeMaterial: snap.material ?? true, guestTools: normalizeGuestTools(snap.tools), guestUntil: until });
  const areas = snap.areaIds.length ? (await tx.select({ id: area.id }).from(area).where(and(eq(area.projectId, projectId), inArray(area.id, snap.areaIds)))).map((r) => r.id) : [];
  await setGrants(tx, projectId, userId, areas);
  if (snap.taskIds.length) {
    const keep = (await tx.select({ id: task.id }).from(task).where(and(eq(task.projectId, projectId), inArray(task.id, snap.taskIds), isNull(task.archivedAt)))).map((r) => r.id);
    await setTaskGrants(tx, projectId, userId, keep);
  }
  if (snap.feed) await tx.insert(calendarFeed).values({ id: snap.feed.id, workspaceId: h.workspaceId, projectId, userId, tokenHash: snap.feed.tokenHash, createdAt: new Date(snap.feed.createdAt) }).onConflictDoNothing();
  await tx.delete(schema.formerMember).where(and(eq(schema.formerMember.projectId, projectId), eq(schema.formerMember.userId, userId)));
  const dto = (await repo.getMemberDto(tx, projectId, userId))!;
  await emitEvent(tx, { scope: scopeOf(projectId), workspaceId: h.workspaceId, type: 'project.member.changed', actorId, opId, entityId: userId, payload: dto });
  await notifyMeChanged(tx, userId);
  return true;
}

/** Projektleitung: abgelaufenen Zugang verlängern (neues Ende oder unbefristet) */
export async function extendGuest(ctx: Ctx, userId: string, input: { opId: string; until: string | null }) {
  return runOperation<GuestDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.guest.restore', request: { projectId: ctx.projectId, userId, until: input.until } }, 200, async (tx) => {
    if (input.until && input.until < today()) throw unprocessable('Das Ende des Zugangs liegt in der Vergangenheit.', { until: ['vergangen'] });
    const p = await repo.getProject(tx, ctx.projectId);
    if (p?.settings?.externalLock) throw unprocessable('Externe Zugriffe sind gesperrt – erst entsperren.');
    const [h] = await tx.select({ reason: guestHold.reason }).from(guestHold).where(and(eq(guestHold.projectId, ctx.projectId), eq(guestHold.userId, userId)));
    if (!h) throw notFound('Diesen ruhenden Gastzugang gibt es nicht.');
    if (!(await restoreGuest(tx, ctx.projectId, userId, { until: input.until }, ctx.actor.id, input.opId))) throw unprocessable('Der Zugang lässt sich nicht wiederherstellen (Person nicht mehr im Workspace).');
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId: input.opId, meta: { action: 'guest-restored', name: input.until ?? '' } });
    return (await guestDto(tx, ctx.projectId, userId))!;
  });
}

/** Ruhenden Zugang endgültig beenden (aus dem Halt löschen) – kommt beim Entsperren nicht zurück */
export async function dropHeldGuest(tx: Tx, projectId: string, userId: string) {
  const r = await tx.delete(guestHold).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, userId))).returning({ userId: guestHold.userId });
  if (!r.length) return false;
  // prüfbare Historie: als beendeter Gast (Name als Schnappschuss)
  const [who] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId));
  await tx
    .insert(schema.formerMember)
    .values({ projectId, userId, name: who?.name ?? '', guest: true })
    .onConflictDoUpdate({ target: [schema.formerMember.projectId, schema.formerMember.userId], set: { guest: true, leftAt: new Date() } });
  return true;
}

/**
 * Auftrag (jede Minute): abgelaufene Gastzugänge ruhen lassen. Der Zugriffsentscheid prüft das Ende zusätzlich bei
 * jeder Anfrage – dieser Lauf beendet offene Live-Verbindungen und entfernt die Mitgliedschaft.
 */
export async function expireGuests(): Promise<number> {
  const due = await db
    .select({ projectId: projectMember.projectId, userId: projectMember.userId, workspaceId: projectMember.workspaceId })
    .from(projectMember)
    .where(and(eq(projectMember.role, 'guest'), sql`${projectMember.guestUntil} < ${today()}`))
    .limit(200);
  let n = 0;
  for (const d of due) {
    await db.transaction(async (tx) => {
      if (await holdGuest(tx, d.projectId, d.userId, 'expired', null, null)) {
        n++;
        await emitEvent(tx, { scope: scopeOf(d.projectId), workspaceId: d.workspaceId, type: 'access.changed', actorId: null, opId: null, meta: { action: 'guest-expired' } });
      }
    });
  }
  return n;
}
