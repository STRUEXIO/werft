import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ProjectWorkspacePreviewDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { AppError, notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { publicProject } from './service.js';

type Q = typeof db | Tx;
const { project, projectMember, workspaceMember } = schema;
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Only management plus administration of both tenants; instance administration alone is never enough. */
export async function movePreview(actor: SessionUser, projectId: string, sourceId: string, targetId: string, q: Q = db): Promise<ProjectWorkspacePreviewDto> {
  await requireWorkspace(actor, sourceId, 'admin', q);
  const { workspace: target } = await requireWorkspace(actor, targetId, 'admin', q);
  const [p] = await q.select().from(project).where(and(eq(project.id, projectId), eq(project.workspaceId, sourceId)));
  const [lead] = await q.select().from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, actor.id)));
  if (!p || lead?.role !== 'lead') throw notFound();
  const members = await q.select({ id: projectMember.userId, role: projectMember.role, name: schema.user.name, sourceSuspended: workspaceMember.suspended })
    .from(projectMember).innerJoin(schema.user, eq(schema.user.id, projectMember.userId))
    .leftJoin(workspaceMember, and(eq(workspaceMember.workspaceId, sourceId), eq(workspaceMember.userId, projectMember.userId)))
    .where(eq(projectMember.projectId, projectId)).orderBy(projectMember.userId);
  const targetMembers = await q.select().from(workspaceMember).where(eq(workspaceMember.workspaceId, targetId)).orderBy(workspaceMember.userId);
  const blockers: string[] = [];
  if (sourceId === targetId) blockers.push('Bitte eine andere Arbeitsgruppe wählen.');
  for (const m of members) {
    const t = targetMembers.find(x => x.userId === m.id);
    if (m.sourceSuspended !== false) blockers.push(`${m.name}: Zugang in der bisherigen Arbeitsgruppe ist gesperrt oder fehlt.`);
    else if (!t || t.suspended) blockers.push(`${m.name}: benötigt zuerst eine aktive Mitgliedschaft in der Ziel-Arbeitsgruppe.`);
    else if (m.role !== 'guest' && t.role === 'guest') blockers.push(`${m.name}: ist im Ziel nur Gast; die Projektrolle würde eingeschränkt.`);
  }
  if (p.settings.templateOf || p.settings.templateRelease) blockers.push('Veröffentlichte Vorlagen können nicht verschoben werden.');
  const keys = [p.key, ...(p.settings.formerKeys ?? [])];
  const others = await q.select({ key: project.key, settings: project.settings }).from(project).where(eq(project.workspaceId, targetId));
  if (others.some(x => [x.key, ...(x.settings.formerKeys ?? [])].some(k => keys.includes(k)))) blockers.push('Ein aktuelles oder früheres Projektkürzel ist im Ziel bereits vergeben.');
  const bookings = await q.select({ id: schema.resourceBooking.id }).from(schema.resourceBooking)
    .innerJoin(schema.projectResource, eq(schema.projectResource.id, schema.resourceBooking.resourceId))
    .where(and(eq(schema.resourceBooking.projectId, projectId), sql`${schema.projectResource.projectId} is null`));
  if (bookings.length) blockers.push('Projekte mit Buchungen gemeinsamer Arbeitsgruppen-Ressourcen können derzeit nicht verschoben werden. Die Buchungshistorie bleibt erhalten.');
  const held = await q.select({ id: schema.guestHold.userId }).from(schema.guestHold).where(eq(schema.guestHold.projectId, projectId));
  if (held.length) blockers.push('Ruhende Gastzugänge zuerst wiederherstellen oder endgültig beenden.');
  const invitations = await q.select().from(schema.invitation).where(and(eq(schema.invitation.workspaceId, sourceId), sql`${schema.invitation.acceptedAt} is null and ${schema.invitation.revokedAt} is null`));
  if (invitations.some(x => x.guest?.projects.some(x => x.projectId === projectId))) blockers.push('Offene Gast-Einladungen für das Projekt zuerst annehmen lassen oder zurückziehen.');
  const planned = await q.select({ id: schema.projectInvitation.invitationId }).from(schema.projectInvitation)
    .innerJoin(schema.invitation, eq(schema.invitation.id, schema.projectInvitation.invitationId))
    .where(and(eq(schema.projectInvitation.workspaceId, sourceId), eq(schema.projectInvitation.projectId, projectId), sql`${schema.invitation.acceptedAt} is null and ${schema.invitation.revokedAt} is null and ${schema.invitation.expiresAt} > now()`));
  if (planned.length) blockers.push('Vorgemerkte Projektmitglieder zuerst beitreten lassen oder die Vormerkungen entfernen.');
  return { projectId, name: p.name, sourceId, targetId, targetName: target.name, members: members.length, blockers,
    fingerprint: fingerprint({ p, members, targetMembers: targetMembers.map(x => [x.userId, x.role, x.suspended, x.version]), blockers }) };
}

export async function moveWorkspace(actor: SessionUser, projectId: string, input: { opId: string; sourceId: string; targetId: string; fingerprint: string }) {
  // Checking also for repetitions. The current status of the project may already be in the goal.
  const [source] = await db.select({ id: schema.workspace.id }).from(schema.workspace).where(eq(schema.workspace.id, input.sourceId));
  if (source) await requireWorkspace(actor, input.sourceId, 'admin');
  else {
    const [receipt] = await db.select().from(schema.operation).where(and(eq(schema.operation.scope, 'instance'), eq(schema.operation.actorId, actor.id), eq(schema.operation.opId, input.opId), eq(schema.operation.kind, 'project.workspace')));
    if (!receipt?.response) throw notFound();
  }
  await requireWorkspace(actor, input.targetId, 'admin');
  const [lead] = await db.select().from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, actor.id)));
  if (lead?.role !== 'lead') throw notFound();
  const { opId, ...request } = input;
  return runOperation({ scope: 'instance', actorId: actor.id, opId, kind: 'project.workspace', request: { projectId, ...request } }, 200, async tx => {
    // Same shortcut as when you create/rename, also for earlier shortcuts without UNIQUE index.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'project-key:' + input.targetId}))`);
    // Same blocking order even when moving in opposite directions; blocks new project/member FCs during preview.
    for (const id of [...new Set([input.sourceId, input.targetId])].sort()) await tx.select().from(schema.workspace).where(eq(schema.workspace.id, id)).for('update');
    await tx.select().from(workspaceMember).where(inArray(workspaceMember.workspaceId, [input.sourceId, input.targetId])).orderBy(workspaceMember.workspaceId, workspaceMember.userId).for('update');
    await tx.select().from(project).where(eq(project.id, projectId)).for('update');
    const preview = await movePreview(actor, projectId, input.sourceId, input.targetId, tx);
    if (preview.fingerprint !== input.fingerprint) throw new AppError(409, 'version_conflict', 'Die Vorschau hat sich geändert. Bitte erneut prüfen.');
    if (preview.blockers.length) throw unprocessable(preview.blockers.join('\n'));
    // Only expired/withdrawn prior reservations may be left; they do not belong in the target tenant.
    await tx.delete(schema.projectInvitation).where(and(eq(schema.projectInvitation.workspaceId, input.sourceId), eq(schema.projectInvitation.projectId, projectId)));
    const [p] = await tx.select().from(project).where(eq(project.id, projectId));
    const settings = { ...p!.settings, teamSeen: {}, teamTaken: {}, roles: p!.settings.roles?.map(r => ({ ...r, teamId: null })) };
    // Never carry runner permissions into a different workspace.
    await tx.update(schema.agent).set({ revoked: new Date(), credential: null, codeHash: null }).where(eq(schema.agent.projectId, projectId));
    await tx.delete(schema.taskAgent).where(eq(schema.taskAgent.projectId, projectId));
    await tx.update(schema.agentRun).set({ state: 'cancelled', answer: null, question: null }).where(and(eq(schema.agentRun.projectId, projectId), inArray(schema.agentRun.state, ['queued', 'running', 'waiting', 'review'])));
    // Composite FCs transmit workspace_id atomically (migration 0090).
    const [moved] = await tx.update(project).set({ workspaceId: input.targetId, settings, version: p!.version + 1 }).where(eq(project.id, projectId)).returning();
    // These tables only reference the stable project ID, not the composite key.
    for (const table of ['calendar_feed', 'guest_hold', 'section', 'status_rule', 'reminder', 'checklist_item', 'file_comment', 'doc_asset', 'doc_comment', 'event_registration', 'task_import_source']) {
      await tx.execute(sql`update ${sql.identifier(table)} set workspace_id = ${input.targetId} where project_id = ${projectId} and workspace_id = ${input.sourceId}`);
    }
    await tx.update(schema.appearance).set({ workspaceId: input.targetId }).where(eq(schema.appearance.key, `project:${projectId}`));
    await tx.update(schema.event).set({ workspaceId: input.targetId }).where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, projectId)));
    await tx.delete(schema.projectPlace).where(eq(schema.projectPlace.projectId, projectId));
    await tx.execute(sql`update team set project_ids = project_ids - ${projectId}::text, version = version + 1 where workspace_id = ${input.sourceId} and project_ids ? ${projectId}::text`);
    for (const workspaceId of [input.sourceId, input.targetId]) await emitEvent(tx, { scope: { type: 'workspace', id: workspaceId }, workspaceId, type: 'project.workspace.changed', entityId: projectId, actorId: actor.id, opId });
    await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId: input.targetId, type: 'project.updated', entityId: projectId, actorId: actor.id, opId, payload: publicProject(moved!) });
    await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId: input.targetId, type: 'access.changed', actorId: actor.id, opId });
    const members = await tx.select({ id: projectMember.userId }).from(projectMember).where(eq(projectMember.projectId, projectId));
    for (const m of members) await notifyMeChanged(tx, m.id);
    return { moved: true, projectId, workspaceId: input.targetId };
  });
}
