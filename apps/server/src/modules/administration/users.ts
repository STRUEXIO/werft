import { randomBytes, createHash } from 'node:crypto';
import { and, eq, gt, like, sql } from 'drizzle-orm';
import type { AdminUserDetailDto, AdminUserTeamsDto } from '@werft/contracts';
import { isLinkGuestEmail } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { notFound, forbidden, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { enqueueMail, mailEnabled } from '../../platform/mail.js';
import { requireAdminScope } from '../workspaces/policy.js';
import { loginProviders } from '../identity/service.js';
import { revokePersonalAccess } from '../../platform/revokeAccess.js';

/**
 * Fresh rights under the admin lock. ADR 0282: delegated user administration ('users') may act on ordinary accounts
 * only – never on instance admins or people with delegated rights (no takeover through e-mail change or reset).
 */
export async function adminActor(tx: Tx, actor: SessionUser, targetId?: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.admins'))`);
  const [u] = await tx.select().from(s.user).where(eq(s.user.id, actor.id));
  if (u?.isInstanceAdmin) return;
  if (!u || !(u.adminScopes ?? []).includes('users')) throw forbidden();
  if (targetId) {
    const [t] = await tx.select({ admin: s.user.isInstanceAdmin, scopes: s.user.adminScopes }).from(s.user).where(eq(s.user.id, targetId));
    if (t && (t.admin || (t.scopes ?? []).length)) throw forbidden('Konten mit Verwaltungsrechten betreut nur die Instanz-Administration.');
  }
}
export async function userDetail(actor: SessionUser, id: string): Promise<AdminUserDetailDto> {
  requireAdminScope(actor, 'users');
  const [u] = await db.select().from(s.user).where(eq(s.user.id, id)); if (!u) throw notFound();
  const sessions = await db.select({ id: s.session.id }).from(s.session).where(and(eq(s.session.userId, id), gt(s.session.expiresAt, new Date())));
  const passkeys = await db.select({ id: s.passkey.id }).from(s.passkey).where(eq(s.passkey.userId, id));
  const accounts = await db.select({ providerId: s.account.providerId, password: sql<boolean>`${s.account.password} is not null` }).from(s.account).where(eq(s.account.userId, id));
  const linked = new Set(accounts.map(a => a.providerId));
  const eligibleProviders = u.loginBlocked || !accounts.some(a => a.providerId !== 'credential') ? [] :
    (await loginProviders(id)).filter(p => linked.has(p.id)).map(({ label, protocol }) => ({ label, protocol }));
  return { id, eligibleProviders, loginBlocked: u.loginBlocked, name: u.name, email: u.email, image: u.image, isInstanceAdmin: u.isInstanceAdmin, adminScopes: (u.adminScopes ?? []) as AdminUserDetailDto['adminScopes'], updatedAt: u.updatedAt.toISOString(), createdAt: u.createdAt.toISOString(), emailVerified: u.emailVerified, linkGuest: isLinkGuestEmail(u.email), sessionCount: sessions.length, passkeyCount: passkeys.length, providerCount: accounts.filter(a => a.providerId !== 'credential').length, hasPassword: accounts.some(a => a.providerId === 'credential' && a.password) };
}
export async function userTeams(actor: SessionUser, id: string): Promise<AdminUserTeamsDto> {
  requireAdminScope(actor, 'users');
  if (!(await db.select({ id: s.user.id }).from(s.user).where(eq(s.user.id, id))).length) throw notFound();
  const rows = await db.select({ t: s.team, w: s.workspace, m: s.workspaceMember }).from(s.team)
    .innerJoin(s.workspace, eq(s.workspace.id, s.team.workspaceId))
    .leftJoin(s.workspaceMember, and(eq(s.workspaceMember.workspaceId, s.team.workspaceId), eq(s.workspaceMember.userId, id)))
    .orderBy(s.workspace.name, s.team.name);
  return { items: rows.filter(r => r.m || r.t.memberIds.includes(id)).map(({ t, w, m }) => ({ id: t.id, name: t.name, workspaceId: w.id, workspaceName: w.name, version: t.version, member: t.memberIds.includes(id), archived: !!w.archivedAt || t.archived, canJoin: !!m && !m.suspended && m.role !== 'guest' && !w.archivedAt && !t.archived })) };
}
export async function setUserTeam(actor: SessionUser, id: string, teamId: string, input: { opId: string; expectedVersion: number; member: boolean }) {
  requireAdminScope(actor, 'users');
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'user.team', request: { id, teamId, ...input } }, 200, async tx => {
    await adminActor(tx, actor);
    const [scope] = await tx.select({ workspaceId: s.team.workspaceId }).from(s.team).where(eq(s.team.id, teamId)); if (!scope) throw notFound();
    // The same block as the existing team management: versions read there must also be protected.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope.workspaceId}))`);
    const [team] = await tx.select().from(s.team).where(eq(s.team.id, teamId)).for('update'); if (!team) throw notFound();
    if (team.version !== input.expectedVersion) throw versionConflict({ version: team.version });
    const [workspace] = await tx.select().from(s.workspace).where(eq(s.workspace.id, team.workspaceId));
    const [member] = await tx.select().from(s.workspaceMember).where(and(eq(s.workspaceMember.workspaceId, team.workspaceId), eq(s.workspaceMember.userId, id)));
    if (input.member && (!workspace || workspace.archivedAt || team.archived || !member || member.suspended || member.role === 'guest')) throw unprocessable('Nur aktive Mitglieder können einem aktiven Team ihrer Arbeitsgruppe hinzugefügt werden.');
    if (!(await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.id, id))).length) throw notFound();
    if (input.member && !team.memberIds.includes(id) && team.memberIds.length >= 1000) throw unprocessable('Ein Team kann höchstens 1000 Personen enthalten.');
    const memberIds = input.member ? [...new Set([...team.memberIds, id])] : team.memberIds.filter(x => x !== id);
    await tx.update(s.team).set({ memberIds,
      deputy: !input.member && (team.leadId === id || team.deputy?.userId === id) ? null : team.deputy,
      leadId: team.leadId === id && !input.member ? null : team.leadId, version: team.version + 1 }).where(eq(s.team.id, teamId));
    await notifyMeChanged(tx, id);
    await emitEvent(tx, { scope: { type: 'workspace', id: team.workspaceId }, workspaceId: team.workspaceId, type: 'settings.changed', actorId: actor.id, opId: input.opId });
    // Team-based area rights must also immediately re-examine already opened projects.
    const projects = await tx.select({ id: s.project.id }).from(s.project).where(eq(s.project.workspaceId, team.workspaceId));
    for (const p of projects) await emitEvent(tx, { scope: { type: 'project', id: p.id }, workspaceId: team.workspaceId, type: 'access.changed', actorId: actor.id, opId: input.opId });
    return { version: team.version + 1 };
  });
}
async function lockedUser(tx: Tx, id: string, expectedVersion: string) {
  const [u] = await tx.select().from(s.user).where(eq(s.user.id, id)).for('update'); if (!u) throw notFound();
  if (u.updatedAt.toISOString() !== expectedVersion) throw versionConflict({ updatedAt: u.updatedAt.toISOString() });
  return u;
}
function requireMail() { if (!mailEnabled() && process.env.WERFT_MAIL_CAPTURE !== '1') throw unprocessable('Der E-Mail-Versand ist nicht eingerichtet.'); }
export async function resetMail(actor: SessionUser, id: string, input: { opId: string; expectedVersion: string }) {
  requireAdminScope(actor, 'users'); requireMail();
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'user.password-mail', request: { id, ...input } }, 200, async tx => {
    await adminActor(tx, actor, id); const u = await lockedUser(tx, id, input.expectedVersion);
    if (isLinkGuestEmail(u.email) || !u.emailVerified) throw unprocessable('Dieser Zugang hat keine bestätigte Anmeldeadresse.');
    const token = randomBytes(32).toString('base64url');
    // Better Auth 1.7: documented reset namespace, plain identifier according to configured adapter.
    // Token and mail are created atomically; the Auth library checks/consumes the token and sets the password.
    await tx.insert(s.verification).values({ id: crypto.randomUUID(), identifier: 'reset-password:' + token, value: id, expiresAt: new Date(Date.now() + 3600000) });
    await enqueueMail(tx, { to: u.email, log: { kind: 'password-reset', actorId: actor.id }, subject: 'Passwort für Werft zurücksetzen', lines: ['Hallo ' + u.name + ',', 'Die Administration hat einen Link zum Zurücksetzen deines Passworts angefordert. Der Link ist eine Stunde gültig.', 'Wenn du dein Passwort nicht ändern möchtest, kannst du diese E-Mail ignorieren.'], button: { label: 'Neues Passwort festlegen', url: config.publicUrl + '/passwort-zuruecksetzen?token=' + token } });
    return { queued: true };
  });
}
export async function endSessions(actor: SessionUser, id: string, input: { opId: string; expectedVersion: string }) {
  requireAdminScope(actor, 'users');
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'user.sessions-end', request: { id, ...input } }, 200, async tx => {
    await adminActor(tx, actor, id); await lockedUser(tx, id, input.expectedVersion);
    await tx.delete(s.session).where(eq(s.session.userId, id));
    // ADR 0374: API accesses and CalDAV passwords end with the sessions
    const revoked = await revokePersonalAccess(tx, id);
    await notifyMeChanged(tx, id);
    return { ended: true, revoked };
  });
}
const emailIdentifier = (token: string) => 'admin-email:' + createHash('sha256').update(token).digest('hex');
export async function requestEmailChange(actor: SessionUser, id: string, input: { opId: string; expectedVersion: string; email: string }) {
  requireAdminScope(actor, 'users'); requireMail();
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'user.email-request', request: { id, ...input } }, 200, async tx => {
    await adminActor(tx, actor, id); const u = await lockedUser(tx, id, input.expectedVersion);
    if (isLinkGuestEmail(u.email) || isLinkGuestEmail(input.email)) throw unprocessable('Gastlink-Adressen lassen sich nicht in reguläre Konten umwandeln.');
    const email = input.email.toLowerCase();
    if (email === u.email || (await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.email, email))).length) throw unprocessable('Diese E-Mail-Adresse wird bereits verwendet.');
    const token = randomBytes(32).toString('base64url');
    await tx.insert(s.verification).values({ id: crypto.randomUUID(), identifier: emailIdentifier(token), value: JSON.stringify({ id, email, previous: u.email, actorId: actor.id }), expiresAt: new Date(Date.now() + 86400000) });
    await enqueueMail(tx, { to: email, log: { kind: 'email-change', actorId: actor.id }, subject: 'Neue Anmeldeadresse für Werft bestätigen', lines: ['Hallo ' + u.name + ',', 'Die Administration möchte diese Adresse für dein Werft-Konto hinterlegen. Bestätige die Änderung innerhalb von 24 Stunden. Bis dahin bleibt deine bisherige Adresse gültig.', 'Wenn du diese Änderung nicht erwartest, ignoriere die E-Mail.'], button: { label: 'E-Mail-Adresse bestätigen', url: config.publicUrl + '/email-bestaetigen?token=' + token } });
    return { queued: true };
  });
}
/** Token is the authorization. GET is deliberately ineffective (mail scanner); confirmation only by POST. */
export async function confirmEmailChange(token: string, opId: string) {
  const identifier = emailIdentifier(token);
  const [record] = await db.select().from(s.verification).where(and(eq(s.verification.identifier, identifier), gt(s.verification.expiresAt, new Date())));
  if (!record) throw notFound('Dieser Bestätigungslink ist ungültig oder abgelaufen.');
  const target = JSON.parse(record.value) as { id: string; email: string; previous: string; actorId: string };
  return runOperation({ scope: 'user:' + target.id, actorId: target.id, opId, kind: 'user.email-confirm', request: { identifier } }, 200, async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.account-email'))`);
    const [r] = await tx.select().from(s.verification).where(and(eq(s.verification.identifier, identifier), gt(s.verification.expiresAt, new Date()))).for('update');
    if (!r) throw notFound();
    if (JSON.parse(r.value).consumed) throw unprocessable('Dieser Bestätigungslink wurde bereits verwendet.');
    const [u] = await tx.select().from(s.user).where(eq(s.user.id, target.id)).for('update');
    if (!u || u.email !== target.previous) throw unprocessable('Die Anmeldeadresse wurde inzwischen geändert.');
    if ((await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.email, target.email))).length) throw unprocessable('Diese Adresse ist inzwischen vergeben.');
    await tx.update(s.user).set({ email: target.email, emailVerified: true, updatedAt: new Date(Math.max(Date.now(), u.updatedAt.getTime() + 1)) }).where(eq(s.user.id, u.id));
    await tx.update(s.verification).set({ value: JSON.stringify({ ...target, consumed: true }) }).where(eq(s.verification.id, r.id));
    await tx.delete(s.verification).where(and(like(s.verification.identifier, 'reset-password:%'), eq(s.verification.value, u.id)));
    await tx.delete(s.session).where(eq(s.session.userId, u.id)); await notifyMeChanged(tx, u.id);
    // Record remains until expiration for idempotent repetition of the same operation, cannot change again.
    await enqueueMail(tx, { to: target.previous, log: { kind: 'email-changed', actorId: target.actorId ?? null }, subject: 'Deine Werft-Anmeldeadresse wurde geändert', lines: ['Die Anmeldeadresse deines Werft-Kontos wurde nach Bestätigung auf ' + target.email + ' geändert.', 'Falls du das nicht veranlasst hast, wende dich bitte an deine Administration.'] });
    return { changed: true };
  });
}

/** An instance block is independent of workspace suspensions and survives provider reactivation. */
export async function blockLogin(actor: SessionUser, id: string, input: { opId: string; expectedVersion: string; blocked: boolean }) {
  if (!actor.isInstanceAdmin || actor.id === id) throw forbidden();
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'user.login-block', request: { id, ...input } }, 200, async tx => {
    await adminActor(tx, actor, id);
    const [admin] = await tx.select().from(s.user).where(eq(s.user.id, actor.id));
    if (!admin?.isInstanceAdmin || admin.loginBlocked) throw forbidden();
    const u = await lockedUser(tx, id, input.expectedVersion);
    if (u.isInstanceAdmin || isLinkGuestEmail(u.email)) throw forbidden();
    await tx.update(s.user).set({ loginBlocked: input.blocked, updatedAt: new Date() }).where(eq(s.user.id, id));
    const sessions = await tx.delete(s.session).where(eq(s.session.userId, id)).returning({ id: s.session.id });
    const revoked = await revokePersonalAccess(tx, id);
    await notifyMeChanged(tx, id);
    return { blocked: input.blocked, sessions: sessions.length, revoked };
  });
}
