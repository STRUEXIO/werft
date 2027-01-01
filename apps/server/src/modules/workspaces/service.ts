import { forgetCalendar } from './calendar.js';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, sql as dsql } from 'drizzle-orm';
import type {
  AdminUserWorkspacesDto,
  CreateInvitationInput,
  CreateWorkspaceInput,
  InvitationDto,
  InvitationPreviewDto,
  MemberDto,
  UpdateMemberInput,
  UpdateWorkspaceInput,
  WorkspaceDto,
} from '@werft/contracts';
import { isLinkGuestEmail, slugify, wouldRemoveLastAdmin, type WorkspaceRole } from '@werft/domain';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, lastSeq, notifyMeChanged } from '../../platform/events.js';
import { currentLanguage } from '../../platform/i18n/index.js';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import * as repo from './repository.js';
import type { GuestInvitation } from './schema.js';
import { requireAdminScope, requireInstanceAdmin, requireWorkspace } from './policy.js';
import { notifyInvitationAccepted } from './welcome.js';

const { workspace, workspaceMember, invitation } = schema;
const INVITATION_DAYS = 14;
const scopeOf = (workspaceId: string) => ({ type: 'workspace' as const, id: workspaceId });

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const acceptUrlOf = (token: string) => `${config.publicUrl}/einladung/${token}`;

/* ---------- Reading (Snapshot + Cursor in a Transaction, Guideline page 8) ---------- */

export async function membersSnapshot(workspaceId: string): Promise<{ items: MemberDto[]; cursor: number }> {
  return db.transaction(
    async (tx) => ({ items: await repo.listMembers(tx, workspaceId), cursor: await lastSeq(tx, scopeOf(workspaceId)) }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function invitationsSnapshot(workspaceId: string): Promise<{ items: InvitationDto[]; cursor: number }> {
  return db.transaction(
    async (tx) => ({ items: await repo.openInvitations(tx, workspaceId), cursor: await lastSeq(tx, scopeOf(workspaceId)) }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/* ---------- Workspaces ---------- */

async function freeSlug(tx: Tx, wanted: string): Promise<string> {
  for (let i = 1; i < 100; i++) {
    const candidate = i === 1 ? wanted : `${wanted.slice(0, 44)}-${i}`;
    if (!(await repo.slugTaken(tx, candidate))) return candidate;
  }
  return `${wanted.slice(0, 38)}-${randomBytes(4).toString('hex')}`;
}

async function addMember(tx: Tx, workspaceId: string, userId: string, role: WorkspaceRole, actorId: string, opId: string | null) {
  await tx.insert(workspaceMember).values({ workspaceId, userId, role });
  const dto = await repo.getMemberDto(tx, workspaceId, userId);
  await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'member.changed', actorId, opId, entityId: userId, payload: dto });
  await notifyMeChanged(tx, userId);
}

async function createInvitation(
  tx: Tx,
  workspaceId: string,
  workspaceName: string,
  email: string,
  role: WorkspaceRole,
  inviter: SessionUser,
  opId: string | null,
  guest: GuestInvitation | null = null,
  projectName?: string,
  sendEmail = true,
) {
  // One open invitation per address: an older one is replaced (new link, new deadline)
  const replaced = await tx
    .update(invitation)
    .set({ revokedAt: new Date() })
    .where(and(eq(invitation.workspaceId, workspaceId), eq(invitation.email, email), isNull(invitation.acceptedAt), isNull(invitation.revokedAt))).returning({ id: invitation.id, role: invitation.role });
  const token = randomBytes(32).toString('base64url');
  const [row] = await tx
    .insert(invitation)
    .values({
      workspaceId,
      email,
      role,
      tokenHash: hashToken(token),
      invitedBy: inviter.id,
      expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000),
      guest,
    })
    .returning();
  if (role !== 'guest') await invitationReplacedImpl?.(tx, workspaceId, replaced.filter(i => i.role !== 'guest').map(i => i.id), row!.id, inviter.id);
  if (sendEmail) await enqueueMail(tx, {
    to: email,
    log: { kind: 'invitation', workspaceId, actorId: inviter.id },
    // Capture the active language before the mail worker loses the request context.
    lang: inviter.language ?? currentLanguage(),
    subject: projectName ? `Einladung zu „${projectName}“` : `Einladung in „${workspaceName}“`,
    lines: [
      'Hallo,',
      projectName
        ? `${inviter.name} lädt dich als Gast zum Projekt „${projectName}“ (${workspaceName}) in Werft ein.`
        : `${inviter.name} lädt dich in den Workspace „${workspaceName}“ in Werft ein.`,
      `Die Einladung ist ${INVITATION_DAYS} Tage gültig.`,
    ],
    button: { label: 'Einladung annehmen', url: acceptUrlOf(token) },
  });
  await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId: inviter.id, opId, entityId: row!.id });
  return { invitation: repo.toInvitationDto(row!), acceptUrl: acceptUrlOf(token) };
}

export interface CreatedWorkspace {
  workspace: WorkspaceDto;
  /** Only at the first response, never from a repetition (token is not saved) */
  acceptUrl?: string;
}

export async function createWorkspace(actor: SessionUser, input: CreateWorkspaceInput) {
  const { opId, ...request } = input;
  return runOperation<CreatedWorkspace>(
    { scope: 'instance', actorId: actor.id, opId, kind: 'workspace.create', request },
    201,
    async (tx) => {
      const slug = input.slug ?? (await freeSlug(tx, slugify(input.name)));
      if (input.slug && (await repo.slugTaken(tx, input.slug))) throw unprocessable('Dieses Kürzel ist schon vergeben.', { slug: ['vergeben'] });
      const [ws] = await tx.insert(workspace).values({ name: input.name, slug, createdBy: actor.id }).returning();
      const adminEmail = input.adminEmail ?? actor.email.toLowerCase();
      await emitEvent(tx, { scope: scopeOf(ws!.id), workspaceId: ws!.id, type: 'workspace.updated', actorId: actor.id, opId, entityId: ws!.id, payload: { name: ws!.name, version: ws!.version } });
      if (adminEmail === actor.email.toLowerCase()) {
        await addMember(tx, ws!.id, actor.id, 'admin', actor.id, opId);
        return { workspace: repo.toWorkspaceDto(ws!, 'admin') };
      }
      const existing = await repo.userByEmail(tx, adminEmail);
      if (existing) {
        await addMember(tx, ws!.id, existing.id, 'admin', actor.id, opId);
        return { workspace: repo.toWorkspaceDto(ws!, null) };
      }
      const created = await createInvitation(tx, ws!.id, ws!.name, adminEmail, 'admin', actor, opId);
      return { workspace: repo.toWorkspaceDto(ws!, null), acceptUrl: created.acceptUrl };
    },
    ({ acceptUrl: _secret, ...rest }) => rest,
  );
}

export async function updateWorkspace(actor: SessionUser, workspaceId: string, role: WorkspaceRole, input: UpdateWorkspaceInput) {
  const { opId, ...request } = input;
  return runOperation<WorkspaceDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'workspace.update', request }, 200, async (tx) => {
    const ws = await repo.getWorkspace(tx, workspaceId, true);
    if (!ws) throw notFound();
    if (ws.version !== input.expectedVersion) throw versionConflict(repo.toWorkspaceDto(ws, role));
    const [row] = await tx
      .update(workspace)
      .set({
        name: input.patch.name ?? ws.name,
        // ADR 0102: Time Zone and Holiday Calendar
        settings: withReply({ ...(ws.settings ?? {}), ...(input.patch.timeZone !== undefined ? { timeZone: input.patch.timeZone } : {}), ...(input.patch.holidays !== undefined ? { holidays: input.patch.holidays } : {}), ...(input.patch.industry !== undefined ? { industry: input.patch.industry ?? undefined } : {}) }, input.patch.commentTaskReply),
        version: ws.version + 1,
      })
      .where(eq(workspace.id, workspaceId))
      .returning();
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'workspace.updated', actorId: actor.id, opId, entityId: workspaceId, payload: { name: row!.name, version: row!.version } });
    forgetCalendar(workspaceId);
    return repo.toWorkspaceDto(row!, role);
  });
}

/* ---------- Members ---------- */

const ADMIN_ONLY = 'Administrationsrechte in Workspaces vergibt nur die Instanz-Administration.';
/**
 * ADR 0282: fresh check under the admin lock – true = full instance admin, false = delegated user administration;
 * anything else (rights withdrawn since the session started) is refused.
 */
async function freshUserAdmin(tx: Tx, actorId: string): Promise<boolean> {
  await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('werft.admins'))`);
  const fresh = await repo.adminUser(tx, actorId);
  if (fresh?.isInstanceAdmin) return true;
  if ((fresh?.adminScopes ?? []).includes('users')) return false;
  throw forbidden();
}

export async function updateMember(actor: SessionUser, workspaceId: string, userId: string, input: UpdateMemberInput, instanceAdmin = false) {
  if (instanceAdmin) requireAdminScope(actor, 'users');
  const { opId, ...request } = input;
  return runOperation<MemberDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'member.update', request: { userId, ...request } }, 200, async (tx) => {
    const delegated = instanceAdmin ? !(await freshUserAdmin(tx, actor.id)) : false;
    // Lock Workspace: Changes to roles run consecutively per Workspace (last administration check)
    if (!(await repo.getWorkspace(tx, workspaceId, true))) throw notFound();
    const m = await repo.membership(tx, workspaceId, userId);
    if (!m) throw notFound('Diese Person ist nicht Mitglied des Workspaces.');
    if (m.version !== input.expectedVersion) throw versionConflict(await repo.getMemberDto(tx, workspaceId, userId));
    const patch = input.patch;
    // ADR 0282: delegated user administration never grants or touches workspace admin rights
    if (delegated && (patch.role === 'admin' || m.role === 'admin')) throw forbidden(ADMIN_ONLY);
    if (m.role === 'guest' && patch.role) throw unprocessable('Gastzugänge werden nicht automatisch zu regulären Mitgliedern.');
    if (userId === actor.id && patch.suspended) throw unprocessable('Du kannst dich nicht selbst sperren.');
    const all = await repo.membersForAdminCheck(tx, workspaceId);
    if (wouldRemoveLastAdmin(all, { userId, role: patch.role, suspended: patch.suspended })) {
      throw unprocessable('Ein Workspace braucht mindestens eine aktive Administration.');
    }
    await tx
      .update(workspaceMember)
      .set({ role: patch.role ?? m.role, suspended: patch.suspended ?? m.suspended, version: m.version + 1 })
      .where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
    const dto = (await repo.getMemberDto(tx, workspaceId, userId))!;
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'member.changed', actorId: actor.id, opId, entityId: userId, payload: dto });
    await notifyMeChanged(tx, userId);
    return dto;
  });
}

export async function removeMember(actor: SessionUser, workspaceId: string, userId: string, actorRole: WorkspaceRole, opId: string, instanceAdmin = false) {
  if (instanceAdmin) requireAdminScope(actor, 'users');
  if (userId !== actor.id && actorRole !== 'admin') throw forbidden('Mitglieder entfernen dürfen nur Administratorinnen und Administratoren.');
  return runOperation<{ removed: true }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'member.remove', request: { userId } }, 200, async (tx) => {
    const delegated = instanceAdmin ? !(await freshUserAdmin(tx, actor.id)) : false;
    if (!(await repo.getWorkspace(tx, workspaceId, true))) throw notFound();
    const m = await repo.membership(tx, workspaceId, userId);
    if (!m) throw notFound('Diese Person ist nicht Mitglied des Workspaces.');
    if (delegated && m.role === 'admin') throw forbidden(ADMIN_ONLY);
    const all = await repo.membersForAdminCheck(tx, workspaceId);
    if (wouldRemoveLastAdmin(all, { userId, removed: true })) throw unprocessable('Ein Workspace braucht mindestens eine aktive Administration.');
    await tx.delete(workspaceMember).where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
    // F12 (ADR 0288): a grant to evaluate times ends with the membership
    await tx.execute(dsql`delete from time_viewer where workspace_id = ${workspaceId} and user_id = ${userId}`);
    await tx.execute(dsql`delete from capacity_viewer where workspace_id = ${workspaceId} and user_id = ${userId}`);
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'member.removed', actorId: actor.id, opId, entityId: userId });
    await notifyMeChanged(tx, userId);
    return { removed: true as const };
  });
}

/* ---------- Invitations ---------- */

export async function invite(actor: SessionUser, workspaceId: string, input: CreateInvitationInput) {
  const { opId, ...request } = input;
  return runOperation<{ invitation: InvitationDto; acceptUrl?: string }>(
    { scope: workspaceId, actorId: actor.id, opId, kind: 'invitation.create', request },
    201,
    async (tx) => {
      const ws = await repo.getWorkspace(tx, workspaceId, true);
      if (!ws) throw notFound();
      const existing = await repo.userByEmail(tx, input.email);
      if (existing) {
        const m = await repo.membership(tx, workspaceId, existing.id);
        if (m) throw unprocessable(m.suspended ? 'Diese Person ist Mitglied, aber gesperrt.' : 'Diese Person ist bereits Mitglied.', { email: ['bereits Mitglied'] });
      }
      const { projectId } = input;
      if (projectId) {
        const { project: p, projectMember: m } = schema;
        const [lead] = await tx.select({ id: p.id }).from(p).innerJoin(m, eq(m.projectId, p.id))
          .where(and(eq(p.id, projectId), eq(p.workspaceId, workspaceId), isNull(p.archivedAt), isNull(p.trashedAt),
            eq(m.userId, actor.id), eq(m.role, 'lead'))).for('share');
        if (!lead || input.role !== 'member') throw forbidden();
      }
      const result = await createInvitation(tx, workspaceId, ws.name, input.email, input.role, actor, opId, null, undefined, input.sendEmail);
      if (projectId) {
        await tx.insert(schema.projectInvitation).values({ workspaceId, projectId, invitationId: result.invitation.id, createdBy: actor.id }).onConflictDoNothing();
        await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId, type: 'project.invitation.changed', actorId: actor.id, opId });
      }
      return result;
    },
    ({ acceptUrl: _secret, ...rest }) => rest,
  );
}

/** Reused link remains valid; the unique secret is never stored in the operation. */
export async function sendInvitation(actor: SessionUser, workspaceId: string, invitationId: string, input: { opId: string; token: string }) {
  await requireWorkspace(actor, workspaceId, 'admin');
  const current = await openInvitationByToken(db, input.token);
  if (!current || current.inv.workspaceId !== workspaceId || current.inv.id !== invitationId || current.inv.role === 'guest') throw invalidInvitation();
  if (!mailEnabled() && process.env.WERFT_MAIL_CAPTURE !== '1') throw unprocessable('Der E-Mail-Versand ist nicht eingerichtet. Bitte den Einladungslink kopieren.');
  return runOperation({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'invitation.send', request: { invitationId, tokenHash: hashToken(input.token) } }, 200, async tx => {
    await requireWorkspace(actor, workspaceId, 'admin', tx);
    const row = await openInvitationByToken(tx, input.token, true);
    if (!row || row.inv.workspaceId !== workspaceId || row.inv.id !== invitationId || row.inv.role === 'guest') throw invalidInvitation();
    const lang = actor.language ?? currentLanguage();
    const expiry = row.inv.expiresAt.toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE', { timeZone: config.timeZone });
    await enqueueMail(tx, {
      to: row.inv.email,
      log: { kind: 'invitation', workspaceId, actorId: actor.id },
      lang,
      subject: 'Einladung in „' + row.wsName + '“',
      lines: ['Hallo,', actor.name + ' lädt dich in die Arbeitsgruppe „' + row.wsName + '“ in Werft ein.', 'Die Einladung ist bis ' + expiry + ' gültig.'],
      button: { label: 'Einladung annehmen', url: acceptUrlOf(input.token) },
    });
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId: actor.id, opId: input.opId, entityId: invitationId });
    return { queued: true as const };
  });
}

export async function revokeInvitation(actor: SessionUser, workspaceId: string, invitationId: string, opId: string) {
  return runOperation<{ revoked: true }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'invitation.revoke', request: { invitationId } }, 200, async (tx) => {
    const rows = await tx
      .update(invitation)
      .set({ revokedAt: new Date() })
      .where(and(eq(invitation.id, invitationId), eq(invitation.workspaceId, workspaceId), isNull(invitation.acceptedAt), isNull(invitation.revokedAt)))
      .returning({ id: invitation.id });
    if (!rows.length) throw notFound('Die Einladung gibt es nicht mehr.');
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId: actor.id, opId, entityId: invitationId });
    return { revoked: true as const };
  });
}

async function openInvitationByToken(q: Tx | typeof db, token: string, forUpdate = false) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const query = q
    .select({ inv: invitation, wsName: workspace.name })
    .from(invitation)
    .innerJoin(workspace, eq(workspace.id, invitation.workspaceId))
    .where(
      and(
        eq(invitation.tokenHash, hashToken(token)),
        isNull(invitation.acceptedAt),
        isNull(invitation.revokedAt),
        gt(invitation.expiresAt, dsql`now()`),
        isNull(workspace.archivedAt),
      ),
    );
  const [row] = forUpdate ? await query.for('update', { of: invitation }) : await query;
  return row ?? null;
}

const invalidInvitation = () => notFound('Diese Einladung ist ungültig, abgelaufen oder wurde schon angenommen.');

export async function previewInvitation(token: string): Promise<InvitationPreviewDto> {
  const row = await openInvitationByToken(db, token);
  if (!row) throw invalidInvitation();
  const inviter = row.inv.invitedBy ? await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, row.inv.invitedBy)) : [];
  return {
    workspaceName: row.wsName,
    email: row.inv.email,
    invitedByName: inviter[0]?.name ?? null,
    expiresAt: row.inv.expiresAt.toISOString(),
    accountExists: !!(await repo.userByEmail(db, row.inv.email)),
    ...(row.inv.guest?.projects.length
      ? {
          guestProjects: (
            await db
              .select({ name: schema.project.name })
              .from(schema.project)
              .where(and(eq(schema.project.workspaceId, row.inv.workspaceId), inArray(schema.project.id, row.inv.guest.projects.map((p) => p.projectId))))
          ).map((p) => p.name),
        }
      : {}),
  };
}

/** Accept an invitation for an existing, logged-in account.The token itself makes the process idempotent. */
export async function acceptInvitation(token: string, userId: string, email: string, registered = false): Promise<{ workspaceId: string }> {
  return db.transaction(async (tx) => {
    const row = await openInvitationByToken(tx, token, true);
    if (!row) throw invalidInvitation();
    if (row.inv.email !== email.toLowerCase()) {
      throw new AppError(403, 'forbidden', `Diese Einladung gilt für ${row.inv.email}. Bitte melde dich mit dieser Adresse an.`);
    }
    const workspaceId = row.inv.workspaceId;
    const m = await repo.membership(tx, workspaceId, userId);
    if (!m) await addMember(tx, workspaceId, userId, row.inv.role, userId, null);
    else if (m.role === 'member' && row.inv.role === 'admin') {
      // Never downgrade; an admin invitation raises an existing membership
      await tx.update(workspaceMember).set({ role: 'admin', version: m.version + 1 }).where(and(eq(workspaceMember.workspaceId, workspaceId), eq(workspaceMember.userId, userId)));
      const dto = await repo.getMemberDto(tx, workspaceId, userId);
      await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'member.changed', actorId: userId, entityId: userId, payload: dto });
      await notifyMeChanged(tx, userId);
    }
    await tx.update(invitation).set({ acceptedAt: new Date(), acceptedBy: userId }).where(eq(invitation.id, row.inv.id));
    await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId: userId, entityId: row.inv.id });
    // Guest invitation (P15): into the projects with stage and release
    for (const entry of row.inv.guest?.projects ?? []) await guestJoins(tx, workspaceId, userId, entry);
    if (row.inv.guest?.projects.length) await notifyMeChanged(tx, userId);
    if (row.inv.role !== 'guest') await memberJoinsImpl?.(tx, workspaceId, row.inv.id, userId);
    await notifyInvitationAccepted(tx, { workspaceId, workspaceName: row.wsName, userId, invitedBy: row.inv.invitedBy, registered });
    return { workspaceId };
  });
}

export { openInvitationByToken };

let memberJoinsImpl: ((tx: Tx, workspaceId: string, invitationId: string, userId: string) => Promise<void>) | null = null;
export function onMemberJoins(fn: NonNullable<typeof memberJoinsImpl>) { memberJoinsImpl = fn; }
let invitationReplacedImpl: ((tx: Tx, workspaceId: string, previousIds: string[], invitationId: string, actorId: string) => Promise<void>) | null = null;
export function onInvitationReplaced(fn: NonNullable<typeof invitationReplacedImpl>) { invitationReplacedImpl = fn; }

/* ---------- Guests (P15) ---------- */

let guestJoinsImpl: ((tx: Tx, workspaceId: string, userId: string, entry: GuestInvitation['projects'][number]) => Promise<void>) | null = null;
/** The project module registers how a guest joins a project (modules only talk about exports) */
export function onGuestJoins(fn: typeof guestJoinsImpl) {
  guestJoinsImpl = fn;
}
async function guestJoins(tx: Tx, workspaceId: string, userId: string, entry: GuestInvitation['projects'][number]) {
  if (!guestJoinsImpl) throw new Error('Gast-Beitritt nicht angemeldet');
  await guestJoinsImpl(tx, workspaceId, userId, entry);
}

type GuestEntry = GuestInvitation['projects'][number];

/**
 * Guest invitation (from the project, project management): an open guest invitation of the same address is
 * supplemented by this project (new link).
 */
export async function inviteGuest(tx: Tx, workspaceId: string, email: string, entry: GuestEntry, inviter: SessionUser, opId: string, projectName: string) {
  const ws = await repo.getWorkspace(tx, workspaceId, true);
  if (!ws) throw notFound();
  const [open] = await tx
    .select()
    .from(invitation)
    .where(and(eq(invitation.workspaceId, workspaceId), eq(invitation.email, email), isNull(invitation.acceptedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, dsql`now()`)));
  if (open && open.role !== 'guest') throw unprocessable('Für diese Adresse gibt es schon eine Einladung als Mitglied.', { email: ['eingeladen'] });
  const projects = [...(open?.guest?.projects ?? []).filter((p) => p.projectId !== entry.projectId), entry];
  return createInvitation(tx, workspaceId, ws.name, email, 'guest', inviter, opId, { projects }, projectName);
}

/** Open invitations to guests that affect a project */
export async function openGuestInvitations(q: Tx | typeof db, workspaceId: string, projectId: string) {
  const rows = await q
    .select()
    .from(invitation)
    .where(and(eq(invitation.workspaceId, workspaceId), eq(invitation.role, 'guest'), isNull(invitation.acceptedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, dsql`now()`)));
  return rows.flatMap((r) => (r.guest?.projects ?? []).filter((p) => p.projectId === projectId).map((p) => ({ row: r, entry: p })));
}

/** Take project from an open guest invitation (no one left, the invitation is revoked) */
export async function withdrawGuestInvitation(tx: Tx, workspaceId: string, invitationId: string, projectId: string, actorId: string, opId: string) {
  const [row] = await tx
    .select()
    .from(invitation)
    .where(and(eq(invitation.id, invitationId), eq(invitation.workspaceId, workspaceId), eq(invitation.role, 'guest'), isNull(invitation.acceptedAt), isNull(invitation.revokedAt)))
    .for('update');
  if (!row || !row.guest?.projects.some((p) => p.projectId === projectId)) throw notFound('Die Einladung gibt es nicht mehr.');
  const projects = row.guest.projects.filter((p) => p.projectId !== projectId);
  await tx
    .update(invitation)
    .set(projects.length ? { guest: { projects } } : { revokedAt: new Date() })
    .where(eq(invitation.id, invitationId));
  await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId, opId, entityId: invitationId });
}

/** Allocation of existing accounts: only instance management, without invitation mail or new link. */
export async function adminUserWorkspaces(actor: SessionUser, userId: string): Promise<AdminUserWorkspacesDto> {
  requireAdminScope(actor, 'users');
  const user = await repo.adminUser(db, userId);
  if (!user) throw notFound();
  const reason = isLinkGuestEmail(user.email) ? 'link_guest' : !user.emailVerified ? 'unverified' : null;
  return { canAssign: !reason, reason, items: await repo.adminMemberships(db, userId) };
}
export async function assignUserWorkspace(actor: SessionUser, userId: string, input: { opId: string; workspaceId: string; role: 'member' | 'admin' }) {
  requireAdminScope(actor, 'users');
  const { workspaceId, role, opId } = input;
  return runOperation({ scope: workspaceId, actorId: actor.id, opId, kind: 'member.assign', request: { userId, role } }, 201, async tx => {
    // Same block as role changes of instance management; no outdated admin rights from the session.
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('werft.admins'))`);
    // fresh rights, not those of the session; delegated user administration assigns members only
    const full = await freshUserAdmin(tx, actor.id);
    if (!full && role === 'admin') throw forbidden(ADMIN_ONLY);
    const ws = await repo.getWorkspace(tx, workspaceId, true);
    if (!ws) throw notFound('Diese Arbeitsgruppe ist nicht verfügbar.');
    const target = await repo.adminUser(tx, userId);
    if (!target) throw notFound();
    if (isLinkGuestEmail(target.email) || !target.emailVerified) throw unprocessable('Nur registrierte Konten mit bestätigter E-Mail-Adresse können direkt zugeordnet werden.');
    // A link that has already been sent must not trigger a subsequent role change after direct assignment.
    // The lock is also used when accepting the invitation.
    const open = await tx.select().from(invitation).where(and(eq(invitation.workspaceId, workspaceId), eq(invitation.email, target.email.toLowerCase()), isNull(invitation.acceptedAt), isNull(invitation.revokedAt))).for('update');
    const existing = await repo.membership(tx, workspaceId, userId);
    if (existing) throw unprocessable('Diese Person hat bereits einen Zugang zu dieser Arbeitsgruppe. Bestehende Rollen und Sperren bleiben erhalten.');
    if (open.some(i => i.role === 'guest' && i.expiresAt > new Date())) throw unprocessable('Für diese Person ist noch eine Gast-Einladung offen. Kläre zuerst den Gastzugang in der Arbeitsgruppe.');
    await addMember(tx, workspaceId, userId, role, actor.id, opId);
    for (const inv of open) {
      if (inv.expiresAt > new Date() && inv.role !== 'guest') {
        await tx.update(invitation).set({ acceptedAt: new Date(), acceptedBy: userId }).where(eq(invitation.id, inv.id));
        await memberJoinsImpl?.(tx, workspaceId, inv.id, userId);
      } else await tx.update(invitation).set({ revokedAt: new Date() }).where(eq(invitation.id, inv.id));
      await emitEvent(tx, { scope: scopeOf(workspaceId), workspaceId, type: 'invitation.changed', actorId: actor.id, opId, entityId: inv.id });
    }
    await notifyInvitationAccepted(tx, { workspaceId, workspaceName: ws.name, userId, invitedBy: actor.id, registered: false });
    return (await repo.getMemberDto(tx, workspaceId, userId))!;
  });
}

/** ADR 0215: Setting default (true/false) or removing default (zero = accept from the instance) */
function withReply<T extends { commentTaskReply?: boolean }>(settings: T, value: boolean | null | undefined): T {
  if (value === undefined) return settings;
  const next = { ...settings };
  if (value === null) delete next.commentTaskReply;
  else next.commentTaskReply = value;
  return next;
}

/* ---------- ADR 0278: provisioning (SCIM) ---------- */

/**
 * Add a person to the workspace on behalf of its identity provider. An existing account (same e-mail) joins as member;
 * otherwise an account without password is created (sign-in via magic link, password reset or SSO). Never for guests or
 * link guests; an existing membership is a conflict (the provider must look up first).
 */
export async function provisionMember(actor: SessionUser, workspaceId: string, input: { email: string; name: string; opId: string }) {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw unprocessable('Ungültige E-Mail-Adresse.');
  if (isLinkGuestEmail(email)) throw unprocessable('Diese Adresse kann nicht bereitgestellt werden.');
  const name = input.name.trim().slice(0, 200) || email.split('@')[0]!;
  return runOperation<{ member: MemberDto; createdAccount: boolean }>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'member.provision', request: { email, name } }, 201, async (tx) => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${'werft.provision:' + email}))`);
    if (!(await repo.getWorkspace(tx, workspaceId, true))) throw notFound();
    let target = await repo.userByEmail(tx, email);
    let createdAccount = false;
    if (!target) {
      const id = crypto.randomUUID();
      await tx.insert(schema.user).values({ id, name, email, emailVerified: true });
      target = await repo.userByEmail(tx, email);
      createdAccount = true;
    }
    if (await repo.membership(tx, workspaceId, target!.id)) throw new AppError(409, 'already_derived', 'Diese Person ist bereits Mitglied des Workspaces.');
    await addMember(tx, workspaceId, target!.id, 'member', actor.id, input.opId);
    return { member: (await repo.getMemberDto(tx, workspaceId, target!.id))!, createdAccount };
  });
}

/** Suspend or reactivate on behalf of the identity provider – same rules as in the interface (last admin, not oneself) */
export async function setMemberSuspended(actor: SessionUser, workspaceId: string, userId: string, suspended: boolean, opId: string) {
  const m = await repo.membership(db, workspaceId, userId);
  if (!m) throw notFound('Diese Person ist nicht Mitglied des Workspaces.');
  if (m.suspended === suspended) return (await repo.getMemberDto(db, workspaceId, userId))!;
  const r = await updateMember(actor, workspaceId, userId, { opId, expectedVersion: m.version, patch: { suspended } });
  return r.body;
}
