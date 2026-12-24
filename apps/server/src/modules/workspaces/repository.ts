import { instanceLimits } from '../../platform/limits.js';
import { config } from '../../app/config.js';
import { DEFAULT_HOLIDAY_REGION } from '@werft/domain';
import { and, asc, eq, gt, isNull, sql as dsql } from 'drizzle-orm';
import type { InvitationDto, MemberDto, WorkspaceDto } from '@werft/contracts';
import type { WorkspaceRole } from '@werft/domain';
import { db, schema, type Tx } from '../../platform/db/index.js';

/**
 * Datenzugriff des Moduls. Jede Abfrage auf Workspace-Daten nimmt die Workspace-ID ausdrücklich entgegen und
 * filtert danach – nie ungefilterte Mandantendaten zurückgeben (Leitlinie, Seite 3).
 */
type Q = Tx | typeof db;
const { workspace, workspaceMember, invitation, user } = schema;

export function toWorkspaceDto(row: typeof workspace.$inferSelect, role: WorkspaceRole | null): WorkspaceDto {
  return { id: row.id, name: row.name, slug: row.slug, version: row.version, role, createdAt: row.createdAt.toISOString(), timeZone: row.settings?.timeZone ?? config.timeZone, holidays: row.settings?.holidays ?? DEFAULT_HOLIDAY_REGION, commentTaskReply: row.settings?.commentTaskReply ?? null, instanceCommentTaskReply: instanceLimits().commentTaskReply ?? null, industry: (row.settings?.industry ?? null) as WorkspaceDto['industry'] };
}

export async function workspacesOfUser(q: Q, userId: string): Promise<WorkspaceDto[]> {
  const rows = await q
    .select({ w: workspace, role: workspaceMember.role })
    .from(workspaceMember)
    .innerJoin(workspace, eq(workspace.id, workspaceMember.workspaceId))
    .where(and(eq(workspaceMember.userId, userId), eq(workspaceMember.suspended, false), isNull(workspace.archivedAt)))
    .orderBy(asc(workspace.name));
  return rows.map((r) => toWorkspaceDto(r.w, r.role));
}

export async function allWorkspaces(q: Q): Promise<WorkspaceDto[]> {
  const rows = await q.select().from(workspace).where(isNull(workspace.archivedAt)).orderBy(asc(workspace.name));
  return rows.map((w) => toWorkspaceDto(w, null));
}

export async function getWorkspace(q: Q, workspaceId: string, forUpdate = false) {
  const query = q.select().from(workspace).where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

export async function slugTaken(q: Q, slug: string): Promise<boolean> {
  const [row] = await q.select({ id: workspace.id }).from(workspace).where(eq(workspace.slug, slug)).limit(1);
  return !!row;
}

export async function membership(q: Q, workspaceId: string, userId: string) {
  const [row] = await q
    .select()
    .from(workspaceMember)
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
  return row ?? null;
}

const memberSelect = {
  m: workspaceMember,
  name: user.name,
  email: user.email,
};

function toMemberDto(r: { m: typeof workspaceMember.$inferSelect; name: string; email: string }): MemberDto {
  return {
    userId: r.m.userId,
    name: r.name,
    email: r.email,
    role: r.m.role,
    suspended: r.m.suspended,
    version: r.m.version,
    joinedAt: r.m.createdAt.toISOString(),
  };
}

export async function listMembers(q: Q, workspaceId: string): Promise<MemberDto[]> {
  const rows = await q
    .select(memberSelect)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(eq(workspaceMember.workspaceId, workspaceId))
    .orderBy(asc(user.name), asc(user.id));
  return rows.map(toMemberDto);
}

export async function getMemberDto(q: Q, workspaceId: string, userId: string): Promise<MemberDto | null> {
  const [row] = await q
    .select(memberSelect)
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
  return row ? toMemberDto(row) : null;
}

export async function membersForAdminCheck(q: Q, workspaceId: string) {
  return q
    .select({ userId: workspaceMember.userId, role: workspaceMember.role, suspended: workspaceMember.suspended })
    .from(workspaceMember)
    .where(eq(workspaceMember.workspaceId, workspaceId));
}

function toInvitationDto(r: typeof invitation.$inferSelect): InvitationDto {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    invitedBy: r.invitedBy,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}

export { toInvitationDto };

export async function openInvitations(q: Q, workspaceId: string): Promise<InvitationDto[]> {
  const rows = await q
    .select()
    .from(invitation)
    .where(
      and(
        eq(invitation.workspaceId, workspaceId),
        isNull(invitation.acceptedAt),
        isNull(invitation.revokedAt),
        gt(invitation.expiresAt, dsql`now()`),
      ),
    )
    .orderBy(asc(invitation.createdAt));
  return rows.map(toInvitationDto);
}

export async function userByEmail(q: Q, email: string) {
  const [row] = await q.select().from(user).where(eq(user.email, email.toLowerCase()));
  return row ?? null;
}

/** Ausschließlich Instanzverwaltung: Mitgliedschafts-Metadaten, keine Projektinhalte. */
export async function adminUser(q: Q, userId: string) {
  const [row] = await q.select().from(user).where(eq(user.id, userId));
  return row ?? null;
}
export async function adminMemberships(q: Q, userId: string) {
  const rows = await q.select({ w: workspace, m: workspaceMember }).from(workspace)
    .leftJoin(workspaceMember, and(eq(workspaceMember.workspaceId, workspace.id), eq(workspaceMember.userId, userId)))
    .orderBy(asc(workspace.name));
  return rows.filter(r => !r.w.archivedAt || r.m).map(({ w, m }) => ({ id: w.id, name: w.name, archived: !!w.archivedAt,
    membership: m ? { role: m.role, suspended: m.suspended, version: m.version } : null }));
}
