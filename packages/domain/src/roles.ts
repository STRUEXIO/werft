/**
 * Roles in the workspace (concept: “Roles, rights and shares with guests”). Guests (P15) only see the projects
 * or areas in which they are invited – no list of members, no projects created, never invite.
 */
export const WORKSPACE_ROLES = ['guest', 'member', 'admin'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
/** Roles assigned through workspace management (guests come through projects) */
export const MEMBER_ROLES = ['member', 'admin'] as const;

const rank: Record<WorkspaceRole, number> = { guest: 0, member: 1, admin: 2 };

/**
 * Levels for guests (P15) and – since 0.66 (ADR 0063) – restricted members: View, comment (comments, replies,
 * chat, reactions), perform (complete/reopen visible tasks, check statuses, check checklists), edit (tasks,
 * files, pages), delete, settings and never invite.
 */
export const GUEST_ACCESS = ['view', 'comment', 'execute', 'edit'] as const;
export type GuestAccess = (typeof GUEST_ACCESS)[number];
const guestRank: Record<GuestAccess, number> = { view: 0, comment: 1, execute: 2, edit: 3 };
export function guestAccessAtLeast(level: GuestAccess, needed: GuestAccess): boolean {
  return guestRank[level] >= guestRank[needed];
}

export function workspaceRoleAtLeast(role: WorkspaceRole | null | undefined, needed: WorkspaceRole): boolean {
  return !!role && rank[role] >= rank[needed];
}

/**
 * A workspace always needs at least one active administration, and checks if a change would remove the last
 * active admin role.
 */
export function wouldRemoveLastAdmin(
  members: ReadonlyArray<{ userId: string; role: WorkspaceRole; suspended: boolean }>,
  change: { userId: string; role?: WorkspaceRole; suspended?: boolean; removed?: boolean },
): boolean {
  const after = members
    .map((m) => (m.userId !== change.userId ? m : change.removed ? null : { ...m, ...change }))
    .filter((m): m is { userId: string; role: WorkspaceRole; suspended: boolean } => !!m);
  return !after.some((m) => m.role === 'admin' && !m.suspended);
}

/**
 * Approval 0.58 N01: Link guests – easy accounts without email and password, created when a project link was
 * first opened. Recognizable at this non-deliverable address (RFC 2606 `.invalid`); never send mail to them.
 */
export const LINK_GUEST_DOMAIN = 'link.werft.invalid';
export const isLinkGuestEmail = (email: string | null | undefined): boolean => !!email && email.toLowerCase().endsWith(`@${LINK_GUEST_DOMAIN}`);
