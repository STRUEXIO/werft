import { policyAllows, requirePolicy } from '../policies/rules.js';
import { publicBrand } from '../administration/publicBrand.js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { CreateProjectLinkInput, JoinProjectLinkResultDto, ProjectLinkDto, PublicProjectLinkDto, UpdateProjectLinkInput } from '@werft/contracts';
import { isGuestTool, isLinkGuestEmail, LINK_GUEST_DOMAIN, normalizeLinkTools, todayIn } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { AppError, forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { auth } from '../../platform/auth.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { emitAccessChanged } from '../access/service.js';
import * as guests from '../projects/guests.js';
import { projectSettings } from '../projects/repository.js';
import { checkPassword, hash, hashPassword, seal, unseal } from '../shares/service.js';
import { unassignFromOpenTasks } from '../tasks/service.js';

/**
 * Approval 0.58 N01 ADR 0055: whole project by link. A link carries level (view/comment/edit), optional
 * password and expiration. Who opens it and enters a name, gets a light link guest account and becomes a
 * project guest with "whole project" - all reading and writing ways check the same rules as for account guests
 * (access area, team areas, guest write list, expiration over `guest_until`Emergency suspension over
 * `guest_hold`Manage only the project management; the link does not confer a workspace membership in the actual
 * sense (role) `guest` sees nothing of the workspace) and never more projects.
 */

const { projectLink, linkGuest, projectMember, guestHold, user, session, workspaceMember, project } = schema;
const today = () => todayIn(config.timeZone);
type Q = Tx | typeof db;
export type LinkCtx = { actor: SessionUser; workspaceId: string; projectId: string; role: string };
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
const urlOf = (token: string) => `${config.publicUrl}/l/${token}`;

/** Manage (list, level, revocation) also goes with “Share by link” – only create new things does not */
async function requireLead(q: Q, ctx: LinkCtx, creating = false) {
  if (ctx.role !== 'lead') throw notFound();
  const [p] = await q.select().from(project).where(eq(project.id, ctx.projectId));
  if (!p) throw notFound();
  if (creating && projectSettings(p).sharing === 'off') throw unprocessable('Teilen per Link ist in diesem Projekt ausgeschaltet.');
  return p;
}

async function dto(q: Q, row: typeof projectLink.$inferSelect, withUrl = true): Promise<ProjectLinkDto> {
  const people = await q
    .select({ userId: linkGuest.userId, name: user.name, createdAt: linkGuest.createdAt, member: projectMember.userId, held: guestHold.userId })
    .from(linkGuest)
    .innerJoin(user, eq(user.id, linkGuest.userId))
    .leftJoin(projectMember, and(eq(projectMember.projectId, linkGuest.projectId), eq(projectMember.userId, linkGuest.userId)))
    .leftJoin(guestHold, and(eq(guestHold.projectId, linkGuest.projectId), eq(guestHold.userId, linkGuest.userId)))
    .where(eq(linkGuest.linkId, row.id))
    .orderBy(linkGuest.createdAt);
  const [by] = row.createdBy ? await q.select({ name: user.name }).from(user).where(eq(user.id, row.createdBy)) : [];
  const [last] = await q
    .select({ at: sql<string | null>`max(${session.updatedAt})::text` })
    .from(session)
    .innerJoin(linkGuest, eq(linkGuest.userId, session.userId))
    .where(eq(linkGuest.linkId, row.id));
  const lastUsed = [row.lastUsedAt?.toISOString() ?? null, last?.at ? new Date(last.at).toISOString() : null].filter(Boolean).sort().pop() ?? null;
  return {
    id: row.id,
    label: row.label,
    access: row.access,
    wholeProject: row.wholeProject,
    areaIds: row.wholeProject ? [] : row.areaIds,
    tools: normalizeLinkTools(row.tools),
    url: withUrl && !row.revokedAt ? urlOf(unseal(row.tokenSealed)) : null,
    expiresOn: row.expiresOn,
    expired: !!row.expiresOn && row.expiresOn < today(),
    hasPassword: !!row.passwordHash,
    createdBy: row.createdBy,
    createdByName: by?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: lastUsed,
    guests: people.filter((p) => p.member || p.held).map((p) => ({ userId: p.userId, name: p.name, active: !!p.member, joinedAt: p.createdAt.toISOString() })),
    version: row.version,
  };
}

export async function list(ctx: LinkCtx): Promise<ProjectLinkDto[]> {
  await requireLead(db, ctx);
  const rows = await db.select().from(projectLink).where(eq(projectLink.projectId, ctx.projectId)).orderBy(desc(projectLink.createdAt));
  const out: ProjectLinkDto[] = [];
  for (const r of rows) out.push(await dto(db, r));
  return out;
}

export async function create(ctx: LinkCtx, input: CreateProjectLinkInput) {
  await requirePolicy(ctx.workspaceId, 'projectLinks');
  const { opId, password, ...rest } = input;
  return runOperation<ProjectLinkDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.link.create', request: { projectId: ctx.projectId, ...rest, password: !!password } },
    201,
    async (tx) => {
      const p = await requireLead(tx, ctx, true);
      if (p.settings?.externalLock) throw unprocessable('Externe Zugriffe sind gesperrt – erst entsperren.');
      if (input.expiresOn && input.expiresOn < today()) throw unprocessable('Das Ende liegt in der Vergangenheit.', { expiresOn: ['vergangen'] });
      // ADR 0235: Scope – Areas must be in the project; tools cleaned (zero = all)
      const areaIds = input.wholeProject ? [] : await guests.checkAreas(tx, ctx.projectId, input.areaIds);
      const token = randomBytes(24).toString('base64url');
      const [row] = await tx
        .insert(projectLink)
        .values({
          workspaceId: ctx.workspaceId,
          projectId: ctx.projectId,
          label: input.label,
          access: input.access,
          wholeProject: input.wholeProject,
          areaIds,
          tools: normalizeLinkTools(input.tools),
          tokenHash: hash(token),
          tokenSealed: seal(token),
          passwordHash: password ? await hashPassword(password) : null,
          expiresOn: input.expiresOn,
          createdBy: ctx.actor.id,
        })
        .returning();
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId, meta: { action: 'project-link-created', name: ACCESS_TEXT[input.access] } });
      return dto(tx, row!);
    },
    // saved response without link (it remains retrievable only via the list – with rights check)
    (b) => ({ ...b, url: null }),
  );
}

const ACCESS_TEXT = { view: 'Ansehen', comment: 'Kommentieren', execute: 'Ausführen', edit: 'Bearbeiten' } as const;

/** Level, Expiration, Password, Title – Level and Expiration apply immediately to all link guests of this link */
export async function update(ctx: LinkCtx, id: string, input: UpdateProjectLinkInput) {
  const { opId, expectedVersion, patch } = input;
  return runOperation<ProjectLinkDto>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.link.update', request: { id, expectedVersion, ...patch, password: patch.password === undefined ? undefined : !!patch.password } },
    200,
    async (tx) => {
      await requireLead(tx, ctx);
      const [row] = await tx.select().from(projectLink).where(and(eq(projectLink.id, id), eq(projectLink.projectId, ctx.projectId))).for('update');
      if (!row || row.revokedAt) throw notFound('Diesen Link gibt es nicht mehr.');
      if (row.version !== expectedVersion) throw versionConflict(await dto(tx, row));
      if (patch.expiresOn && patch.expiresOn < today()) throw unprocessable('Das Ende liegt in der Vergangenheit.', { expiresOn: ['vergangen'] });
      // ADR 0235: Change scope – immediately affects all link guests of this link
      const whole = patch.wholeProject ?? row.wholeProject;
      const scope =
        patch.wholeProject !== undefined || patch.areaIds !== undefined
          ? { wholeProject: whole, areaIds: whole ? [] : await guests.checkAreas(tx, ctx.projectId, patch.areaIds ?? row.areaIds) }
          : null;
      if (scope && !scope.wholeProject && !scope.areaIds.length) throw unprocessable('Bitte das ganze Projekt oder mindestens einen Bereich wählen.', { areaIds: ['leer'] });
      const [next] = await tx
        .update(projectLink)
        .set({
          ...(patch.label !== undefined ? { label: patch.label } : {}),
          ...(patch.access !== undefined ? { access: patch.access } : {}),
          ...(scope ? { wholeProject: scope.wholeProject, areaIds: scope.areaIds } : {}),
          ...(patch.tools !== undefined ? { tools: normalizeLinkTools(patch.tools) } : {}),
          ...(patch.expiresOn !== undefined ? { expiresOn: patch.expiresOn } : {}),
          ...(patch.password !== undefined ? { passwordHash: patch.password ? await hashPassword(patch.password) : null } : {}),
          version: row.version + 1,
        })
        .where(eq(projectLink.id, id))
        .returning();
      if (patch.access !== undefined || patch.expiresOn !== undefined || scope || patch.tools !== undefined) await applyToGuests(tx, ctx, next!, opId);
      return dto(tx, next!);
    },
  );
}

/** Transfer the level and end of a link to all its link guests (active and dormant) */
async function applyToGuests(tx: Tx, ctx: LinkCtx, link: typeof projectLink.$inferSelect, opId: string) {
  const ids = (await tx.select({ userId: linkGuest.userId }).from(linkGuest).where(eq(linkGuest.linkId, link.id))).map((r) => r.userId);
  if (!ids.length) return;
  const active = await tx
    .update(projectMember)
    .set({ guestAccess: link.access, guestUntil: link.expiresOn, guestWhole: link.wholeProject, guestTools: normalizeLinkTools(link.tools), version: sql`${projectMember.version} + 1` })
    .where(and(eq(projectMember.projectId, link.projectId), inArray(projectMember.userId, ids), eq(projectMember.role, 'guest')))
    .returning({ userId: projectMember.userId });
  // ADR 0235: Areas of the link for all active link guests
  const areaIds = link.wholeProject ? [] : link.areaIds;
  for (const a of active) await guests.setGrants(tx, link.projectId, a.userId, areaIds);
  const held = await tx.select().from(guestHold).where(and(eq(guestHold.projectId, link.projectId), inArray(guestHold.userId, ids)));
  for (const h of held)
    await tx
      .update(guestHold)
      .set({ snapshot: { ...h.snapshot, access: link.access, until: link.expiresOn, wholeProject: link.wholeProject, areaIds, tools: normalizeLinkTools(link.tools) } })
      .where(and(eq(guestHold.projectId, h.projectId), eq(guestHold.userId, h.userId)));
  // expired and extended: retrieve dormant access (not during a lock)
  for (const h of held) if (h.reason === 'expired' && (!link.expiresOn || link.expiresOn >= today())) await guests.restoreGuest(tx, link.projectId, h.userId, { until: link.expiresOn, reason: 'expired' }, ctx.actor.id, opId);
  for (const a of active) await notifyMeChanged(tx, a.userId);
  await emitAccessChanged(tx, ctx, opId);
}

/**
 * Revocation: the link no longer applies, each membership (even resting) of its link guests ends, their
 * sessions are deleted – open views get “no access” at the next call or via the live match.
 */
export async function revokeTx(tx: Tx, actor: SessionUser, id: string, opId: string): Promise<boolean> {
  const [row] = await tx.select().from(projectLink).where(eq(projectLink.id, id)).for('update');
  if (!row || row.revokedAt) return false;
  await tx.update(projectLink).set({ revokedAt: new Date(), version: row.version + 1 }).where(eq(projectLink.id, id));
  const ctx = { actor, workspaceId: row.workspaceId, projectId: row.projectId };
  const people = await tx.select({ userId: linkGuest.userId, name: user.name }).from(linkGuest).innerJoin(user, eq(user.id, linkGuest.userId)).where(eq(linkGuest.linkId, id));
  for (const g of people) await endLinkGuest(tx, ctx, g.userId, g.name, opId);
  await emitEvent(tx, { scope: scopeOf(row.projectId), workspaceId: row.workspaceId, type: 'access.changed', actorId: actor.id, opId, meta: { action: 'project-link-revoked', name: row.label || ACCESS_TEXT[row.access] } });
  return true;
}

async function endLinkGuest(tx: Tx, ctx: { actor: SessionUser; workspaceId: string; projectId: string }, userId: string, name: string, opId: string) {
  const [m] = await tx.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId)));
  if (m) {
    await unassignFromOpenTasks(tx, ctx, userId, opId);
    await tx
      .insert(schema.formerMember)
      .values({ projectId: ctx.projectId, userId, name, guest: true })
      .onConflictDoUpdate({ target: [schema.formerMember.projectId, schema.formerMember.userId], set: { name, guest: true, leftAt: new Date() } });
    await tx.delete(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId)));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'project.member.removed', actorId: ctx.actor.id, opId, entityId: userId });
  } else await guests.dropHeldGuest(tx, ctx.projectId, userId);
  await tx.update(workspaceMember).set({ suspended: true }).where(and(eq(workspaceMember.workspaceId, ctx.workspaceId), eq(workspaceMember.userId, userId)));
  await tx.delete(session).where(eq(session.userId, userId));
  await notifyMeChanged(tx, userId);
}

export async function revoke(ctx: LinkCtx, id: string, opId: string) {
  return runOperation<{ revoked: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.link.revoke', request: { id } }, 200, async (tx) => {
    if (ctx.role !== 'lead') throw notFound();
    const [row] = await tx.select({ projectId: projectLink.projectId }).from(projectLink).where(eq(projectLink.id, id));
    if (!row || row.projectId !== ctx.projectId || !(await revokeTx(tx, ctx.actor, id, opId))) throw notFound('Diesen Link gibt es nicht mehr.');
    return { revoked: true as const };
  });
}

/** Remove an individual link guest (project management) – via the guest management or “External access” */
export async function isLinkGuest(q: Q, userId: string) {
  const [r] = await q.select({ linkId: linkGuest.linkId }).from(linkGuest).where(eq(linkGuest.userId, userId));
  return r ?? null;
}

/* ---------- Approval 0.63: “Share by link” – link guests rest ---------- */

/**
 * Project setting “Share by link → Off”: all link guests of the project rest ()`guest_hold`, reason `links` –
 * the same mechanism as the process and the emergency lock, so that every read, write, file retrieval and live
 * room immediately no longer sees the access. Account guests and members are not affected. Sessions remain (for
 * the understandable message and later re-enter) but no longer have any rights.
 */
export async function pauseLinkGuests(tx: Tx, projectId: string, actorId: string | null, opId: string | null): Promise<number> {
  const rows = await tx
    .select({ userId: linkGuest.userId })
    .from(linkGuest)
    .innerJoin(projectMember, and(eq(projectMember.projectId, linkGuest.projectId), eq(projectMember.userId, linkGuest.userId)))
    .where(eq(linkGuest.projectId, projectId));
  let n = 0;
  for (const r of rows) if (await guests.holdGuest(tx, projectId, r.userId, 'links', actorId, opId)) n++;
  return n;
}

/**
 * Re-engage: only link guests of valid links come back. Revoked links remain terminated, expired rest as
 * expired, during an emergency block they rest with reason `lock` (unlock then gets them back).
 */
export async function resumeLinkGuests(tx: Tx, projectId: string, actorId: string, opId: string): Promise<number> {
  const [p] = await tx.select().from(project).where(eq(project.id, projectId));
  const held = await tx
    .select({ userId: guestHold.userId, revokedAt: projectLink.revokedAt, expiresOn: projectLink.expiresOn })
    .from(guestHold)
    .innerJoin(linkGuest, eq(linkGuest.userId, guestHold.userId))
    .innerJoin(projectLink, eq(projectLink.id, linkGuest.linkId))
    .where(and(eq(guestHold.projectId, projectId), eq(guestHold.reason, 'links')));
  let n = 0;
  for (const h of held) {
    if (h.revokedAt) await guests.dropHeldGuest(tx, projectId, h.userId);
    else if (h.expiresOn && h.expiresOn < today()) await tx.update(guestHold).set({ reason: 'expired' }).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, h.userId)));
    else if (p?.settings?.externalLock) await tx.update(guestHold).set({ reason: 'lock' }).where(and(eq(guestHold.projectId, projectId), eq(guestHold.userId, h.userId)));
    else if (await guests.restoreGuest(tx, projectId, h.userId, { reason: 'links' }, actorId, opId)) n++;
  }
  return n;
}

/** Approval 0.63: state of own link guest access (for `/api/me`) */
export async function linkAccessOf(userId: string): Promise<{ projectId: string; project: string; state: 'active' | 'paused' | 'locked' | 'expired' } | null> {
  const [lg] = await db.select({ projectId: linkGuest.projectId, name: project.name }).from(linkGuest).innerJoin(project, eq(project.id, linkGuest.projectId)).where(eq(linkGuest.userId, userId));
  if (!lg) return null;
  const [m] = await db.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, lg.projectId), eq(projectMember.userId, userId)));
  if (m) return { projectId: lg.projectId, project: lg.name, state: 'active' };
  const [h] = await db.select({ reason: guestHold.reason }).from(guestHold).where(and(eq(guestHold.projectId, lg.projectId), eq(guestHold.userId, userId)));
  if (!h) return null;
  return { projectId: lg.projectId, project: lg.name, state: h.reason === 'links' ? 'paused' : h.reason === 'lock' ? 'locked' : 'expired' };
}

/**
 * B02 (review 0.64): Adjustment of old status from 0.63.0 – “Exit by link”, but still active link guest
 * membership without stop. Expires at start (and as often as desired): per affected project under the same
 * project block as joining and settings; only link guests, never account guests. Rest ends live connections
 * (`project.member.removed`); the course holds the cleanup. Second run finds nothing more.
 */
export async function repairPausedLinkGuests(): Promise<number> {
  const rows = await db
    .selectDistinct({ projectId: linkGuest.projectId, workspaceId: project.workspaceId })
    .from(linkGuest)
    .innerJoin(projectMember, and(eq(projectMember.projectId, linkGuest.projectId), eq(projectMember.userId, linkGuest.userId)))
    .innerJoin(project, eq(project.id, linkGuest.projectId))
    .where(sql`${project.settings}->>'sharing' = 'off'`);
  let total = 0;
  for (const r of rows) {
    total += await db.transaction(async (tx) => {
      const [p] = await tx.select().from(project).where(eq(project.id, r.projectId)).for('update');
      if (!p || projectSettings(p).sharing !== 'off') return 0;
      const n = await pauseLinkGuests(tx, r.projectId, null, null);
      if (n) await emitEvent(tx, { scope: scopeOf(r.projectId), workspaceId: r.workspaceId, type: 'access.changed', actorId: null, opId: null, meta: { action: 'project-links-paused', name: `Bestandsbereinigung: ${n}` } });
      return n;
    });
  }
  if (total) console.log(`Projektlinks: ${total} Linkgast-Zugänge in Projekten mit „Teilen per Link aus“ ruhen jetzt (Bestandsbereinigung).`);
  return total;
}

/* ---------- Overviews (external access, emergency block) ---------- */

export async function linksOf(projectIds: string[]) {
  if (!projectIds.length) return [];
  const rows = await db.select().from(projectLink).where(inArray(projectLink.projectId, projectIds)).orderBy(desc(projectLink.createdAt));
  const out: (ProjectLinkDto & { projectId: string })[] = [];
  for (const r of rows) out.push({ ...(await dto(db, r, false)), projectId: r.projectId });
  return out;
}

export async function activeCount(q: Q, projectId: string): Promise<number> {
  const [r] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(projectLink)
    .where(and(eq(projectLink.projectId, projectId), isNull(projectLink.revokedAt), sql`(${projectLink.expiresOn} is null or ${projectLink.expiresOn} >= ${today()})`));
  return r?.n ?? 0;
}

/* ---------- Public: Preview and Entry ---------- */

interface Resolved {
  link: typeof projectLink.$inferSelect;
  project: typeof project.$inferSelect;
}

/** Does this link apply right now? null = unknown, retracted, expired, Shared, Project archived or blocked */
export async function resolve(token: string): Promise<Resolved | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [link] = await db.select().from(projectLink).where(eq(projectLink.tokenHash, hash(token)));
  if (!link || link.revokedAt || (link.expiresOn && link.expiresOn < today())) return null;
  const [p] = await db.select().from(project).where(eq(project.id, link.projectId));
  if (!p || p.archivedAt || projectSettings(p).sharing === 'off' || p.settings?.externalLock) return null;
  // ADR 0282: policy off = existing links rest as well
  if (!(await policyAllows(p.workspaceId, 'projectLinks'))) return null;
  return { link, project: p };
}

async function signedInState(r: Resolved, viewer: SessionUser | null): Promise<PublicProjectLinkDto['signedIn']> {
  if (!viewer) return null;
  const [m] = await db.select({ role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, r.project.id), eq(projectMember.userId, viewer.id)));
  const lg = await isLinkGuest(db, viewer.id);
  return { name: viewer.name, linkGuest: isLinkGuestEmail(viewer.email), member: !!m && (!lg || lg.linkId === r.link.id), projectId: m ? r.project.id : null };
}

export async function preview(token: string, viewer: SessionUser | null): Promise<PublicProjectLinkDto | null> {
  const r = await resolve(token);
  if (!r) return null;
  const s = projectSettings(r.project);
  return { project: r.project.name, brand: await publicBrand(r.project.id), label: r.link.label, access: r.link.access, expiresOn: r.link.expiresOn, hasPassword: !!r.link.passwordHash, tools: ['tasks', ...s.tools.filter((x) => x !== 'overview' && (r.link.tools ? (r.link.tools as string[]).includes(x) : isGuestTool(x)))], signedIn: await signedInState(r, viewer) };
}

/** Session cookie such as Better Auth (Token.HMAC-SHA256, Base64, URL-encoded) */
async function sessionCookie(token: string, expires: Date): Promise<string> {
  const ctx = await auth.$context;
  const c = ctx.authCookies.sessionToken;
  const sig = createHmac('sha256', ctx.secret).update(token).digest('base64');
  const o = c.attributes;
  const parts = [`${c.name}=${encodeURIComponent(`${token}.${sig}`)}`, `Path=${o.path ?? '/'}`, `Expires=${expires.toUTCString()}`, 'HttpOnly'];
  if (o.secure) parts.push('Secure');
  parts.push(`SameSite=${o.sameSite ? String(o.sameSite).charAt(0).toUpperCase() + String(o.sameSite).slice(1) : 'Lax'}`);
  return parts.join('; ');
}

/** For tests only: stop targeted (before or after the accession ban) to test parallel processes */
export const joinHooks: { beforeLock?: () => Promise<void>; afterLock?: () => Promise<void> } = {};

export interface JoinOutcome {
  body: JoinProjectLinkResultDto;
  cookie: string | null;
}

/**
 * Join: Name (self-specified) and password if applicable. Already registered as a link guest of this link or as
 * a project member → just continue. Signed in with another account → Note (we do not sign anyone off silently).
 */
export async function join(token: string, input: { name: string; password?: string }, viewer: SessionUser | null, meta: { ip: string | null; userAgent: string | null }): Promise<JoinOutcome> {
  const r = await resolve(token);
  if (!r) throw notFound('Dieser Link ist ungültig, abgelaufen oder wurde zurückgezogen.');
  const state = await signedInState(r, viewer);
  if (state?.member) return { body: { projectId: r.project.id, workspaceId: r.project.workspaceId }, cookie: null };
  if (state && !state.linkGuest) throw new AppError(409, 'signed_in', `Du bist als ${state.name} angemeldet. Melde dich ab oder öffne den Link in einem privaten Fenster.`);
  if (r.link.passwordHash) {
    if (!input.password) throw new AppError(401, 'password_required', 'Dieser Link ist mit einem Passwort geschützt.');
    if (!(await checkPassword(input.password, r.link.passwordHash))) throw new AppError(403, 'password_wrong', 'Das Passwort stimmt nicht.');
  }
  const userId = randomUUID();
  const token2 = randomBytes(32).toString('base64url');
  // Session maximum 30 days; the access itself ends with the link (guest_until, revocation)
  const expires = new Date(Date.now() + 30 * 86_400_000);
  await db.transaction(async (tx) => {
    await joinHooks.beforeLock?.();
    // B01 (check 0.64): fixed blocking order project → LINKProject settings (Share out), updateProject
    // and the emergency block block the same project line, thereby successively running joining and switching off:
    // Turning off first → joining looks “look” and fails; joining first → turning off leaves the new
    // All tests after that, immediately before the docking.
    const [p] = await tx.select().from(project).where(eq(project.id, r.project.id)).for('update');
    const [link] = await tx.select().from(projectLink).where(eq(projectLink.id, r.link.id)).for('update');
    await joinHooks.afterLock?.();
    if (!link || link.revokedAt || (link.expiresOn && link.expiresOn < today()) || !p || p.archivedAt || p.settings?.externalLock || projectSettings(p).sharing === 'off')
      throw notFound('Dieser Link ist ungültig, abgelaufen oder wurde zurückgezogen.');
    await tx.insert(user).values({ id: userId, name: input.name.trim(), email: `${userId}@${LINK_GUEST_DOMAIN}`, emailVerified: false });
    await tx.insert(workspaceMember).values({ workspaceId: p.workspaceId, userId, role: 'guest' });
    await guests.joinAsGuest(tx, p.workspaceId, userId, { projectId: p.id, access: link.access, wholeProject: link.wholeProject, areaIds: link.wholeProject ? [] : link.areaIds, tools: link.tools, until: link.expiresOn }, userId, null);
    await tx.insert(linkGuest).values({ userId, linkId: link.id, projectId: p.id });
    await tx.update(projectLink).set({ lastUsedAt: new Date() }).where(eq(projectLink.id, link.id));
    await tx.insert(session).values({ id: randomUUID(), token: token2, userId, expiresAt: expires, ipAddress: meta.ip, userAgent: meta.userAgent?.slice(0, 300) ?? null });
    // History: who came to the link (name self-inscribed)
    await emitEvent(tx, { scope: scopeOf(p.id), workspaceId: p.workspaceId, type: 'access.changed', actorId: userId, opId: null, meta: { action: 'project-link-joined', name: input.name.trim() } });
  });
  return { body: { projectId: r.project.id, workspaceId: r.project.workspaceId }, cookie: await sessionCookie(token2, expires) };
}

/** Link guests may not turn their account into a full-fledged one (email, password, passkey) */
export function guardLinkGuestAuth(viewer: SessionUser | null, path: string) {
  if (!viewer || !isLinkGuestEmail(viewer.email)) return;
  if (/\/api\/auth\/(sign-out|get-session|list-sessions)$/.test(path)) return;
  throw forbidden('Über einen Projektlink gibt es kein eigenes Konto zum Verwalten.');
}
