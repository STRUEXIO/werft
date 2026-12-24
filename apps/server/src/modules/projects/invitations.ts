import { and, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { SessionUser } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { onMemberJoins, onInvitationReplaced } from '../workspaces/service.js';
import { getMemberDto } from './repository.js';

const { invitation: inv, projectInvitation: pending, projectMember: pm, workspaceMember: wm, project } = schema;
const open = (workspaceId: string) => and(eq(inv.workspaceId, workspaceId), ne(inv.role, 'guest'), isNull(inv.acceptedAt), isNull(inv.revokedAt), gt(inv.expiresAt, sql`now()`));

/** Nur Arbeitsgruppen-Admins oder die einladende Projektleitung sehen offene Adressen. */
async function maySee(q: Tx | typeof db, workspaceId: string, actorId: string) {
  const [member] = await q.select().from(wm).where(and(eq(wm.workspaceId, workspaceId), eq(wm.userId, actorId), eq(wm.suspended, false)));
  if (!member) throw notFound();
  return member.role === 'admin' ? undefined : eq(inv.invitedBy, actorId);
}

export async function list(workspaceId: string, projectId: string, actorId: string) {
  const permission = await maySee(db, workspaceId, actorId);
  return db.select({ id: inv.id, email: inv.email, expiresAt: inv.expiresAt, assigned: sql<boolean>`${pending.invitationId} is not null` })
    .from(inv).leftJoin(pending, and(eq(pending.invitationId, inv.id), eq(pending.projectId, projectId), eq(pending.workspaceId, workspaceId)))
    .where(and(open(workspaceId), permission ? or(permission, sql`${pending.invitationId} is not null`) : undefined)).orderBy(inv.email);
}

export async function change(actor: SessionUser, workspaceId: string, projectId: string, invitationId: string, add: boolean, opId: string) {
  return runOperation({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.invitation.change', request: { projectId, invitationId, add } }, 200, async tx => {
    const permission = await maySee(tx, workspaceId, actor.id);
    const [row] = await tx.select().from(inv).where(and(open(workspaceId), eq(inv.id, invitationId))).for('update');
    if (!row) throw notFound('Diese Einladung ist nicht mehr offen.');
    const [already] = await tx.select().from(pending).where(and(eq(pending.workspaceId, workspaceId), eq(pending.projectId, projectId), eq(pending.invitationId, invitationId)));
    if (permission && row.invitedBy !== actor.id && !already) throw notFound();
    if (add) await tx.insert(pending).values({ workspaceId, projectId, invitationId, createdBy: actor.id }).onConflictDoNothing();
    else await tx.delete(pending).where(and(eq(pending.workspaceId, workspaceId), eq(pending.projectId, projectId), eq(pending.invitationId, invitationId)));
    await changed(tx, workspaceId, projectId, actor.id, opId);
    return { assigned: add };
  });
}

async function changed(tx: Tx, workspaceId: string, projectId: string, actorId: string, opId?: string) {
  // Keine E-Mail oder Einladungskennung im allgemein sichtbaren Projektstrom.
  await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId, type: 'project.invitation.changed', actorId, opId });
}

onMemberJoins(async (tx, workspaceId, invitationId, userId) => {
  const rows = await tx.select({ p: pending, archived: project.archivedAt, trashed: project.trashedAt }).from(pending)
    .innerJoin(project, and(eq(project.id, pending.projectId), eq(project.workspaceId, workspaceId)))
    .where(and(eq(pending.workspaceId, workspaceId), eq(pending.invitationId, invitationId)));
  const [member] = await tx.select().from(wm).where(and(eq(wm.workspaceId, workspaceId), eq(wm.userId, userId)));
  for (const { p, archived, trashed } of rows) {
    // Rechte erneut prüfen: eine inzwischen entzogene Leitung darf keine späteren Zugänge erteilen.
    const [grantor] = p.createdBy ? await tx.select({ id: pm.userId }).from(pm).innerJoin(wm, and(eq(wm.workspaceId, workspaceId), eq(wm.userId, pm.userId)))
      .where(and(eq(pm.workspaceId, workspaceId), eq(pm.projectId, p.projectId), eq(pm.userId, p.createdBy), eq(pm.role, 'lead'), eq(wm.suspended, false))) : [];
    if (grantor && member && !member.suspended && member.role !== 'guest' && !archived && !trashed) {
      const inserted = await tx.insert(pm).values({ workspaceId, projectId: p.projectId, userId, role: 'member' }).onConflictDoNothing().returning();
      if (inserted.length) {
        await tx.delete(schema.formerMember).where(and(eq(schema.formerMember.projectId, p.projectId), eq(schema.formerMember.userId, userId)));
        await emitEvent(tx, { scope: { type: 'project', id: p.projectId }, workspaceId, type: 'project.member.changed', actorId: userId, entityId: userId, payload: await getMemberDto(tx, p.projectId, userId) });
        await notifyMeChanged(tx, userId);
      }
    }
    await changed(tx, workspaceId, p.projectId, userId);
  }
  await tx.delete(pending).where(and(eq(pending.workspaceId, workspaceId), eq(pending.invitationId, invitationId)));
});

onInvitationReplaced(async (tx, workspaceId, previousIds, invitationId, actorId) => {
  if (!previousIds.length) return;
  const rows = await tx.select().from(pending).where(and(eq(pending.workspaceId, workspaceId), inArray(pending.invitationId, previousIds)));
  for (const row of rows) {
    await tx.insert(pending).values({ ...row, invitationId }).onConflictDoNothing();
    await changed(tx, workspaceId, row.projectId, actorId);
  }
  await tx.delete(pending).where(and(eq(pending.workspaceId, workspaceId), inArray(pending.invitationId, previousIds)));
});
