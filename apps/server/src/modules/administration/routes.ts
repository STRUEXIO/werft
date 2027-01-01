import { z } from 'zod';
import * as users from './users.js';
import { Hono } from 'hono';
import nodemailer from 'nodemailer';
import { and, eq } from 'drizzle-orm';
import { adminEmailInput, adminTeamMemberInput, updateMemberInput, opIdSchema, assignUserWorkspaceInput, adminUserInput, brandingInput, instanceInput, limitsInput, profileInput, teamInput } from '@werft/contracts';
import { saveLimits, storageDto } from './storage.js';
import { checkTarget, retryStorageMove, saveStorage, storageBackendDto } from './storageBackend.js';
import { storageBackendInput, storageCheckInput } from '@werft/contracts';
import { securityAlertsInput } from '@werft/contracts';
import * as alerts from './alerts.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson, unprocessable } from '../../app/errors.js';
import { imapVerifyInput, type ImapVerifyDto } from '@werft/contracts';
import { hit } from '../../platform/ratelimit.js';
import { db, schema } from '../../platform/db/index.js';
import { requireAdminScope, requireWorkspace, requireInstanceAdmin } from '../workspaces/policy.js';
import { requireProject } from '../projects/policy.js';
import { purgeOn } from '../projects/trash.js';
import { brandScope, teamBrandScope } from './policy.js';
import { getInstance, getTeams } from './repository.js';
import { imapOf, instanceDto, smtpOf } from './runtime.js';
import { brandingDto, effectiveCover, saveAdminRole, saveBrand, saveInstance, saveProfile, saveTeam } from './service.js';
import { adminUserWorkspaces, assignUserWorkspace, updateMember, removeMember } from '../workspaces/service.js';
export const administration = new Hono<AppEnv>();
administration.get('/admin/settings', async (c) => {
  requireInstanceAdmin(requireUser(c));
  return c.json(instanceDto(await getInstance()));
});
/** 0.154 (ADR 0156): effective boundaries, storage, storage, backup – only technical metadata */
administration.get('/admin/storage', async (c) => {
  requireInstanceAdmin(requireUser(c));
  return c.json(await storageDto());
});
/** ADR 0280: file storage (volume or S3) – keys are never returned */
administration.get('/admin/storage-backend', async (c) => {
  requireInstanceAdmin(requireUser(c));
  return c.json(storageBackendDto(await getInstance()));
});
administration.post('/admin/storage-backend/check', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  await hit(`storage-check:${user.id}`, 10, 60_000);
  return c.json(await checkTarget(user, (await parseJson(c, storageCheckInput)).target));
});
administration.put('/admin/storage-backend', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  await hit(`storage-check:${user.id}`, 10, 60_000);
  const r = await saveStorage(user, await parseJson(c, storageBackendInput));
  return c.json(r.body, r.status);
});
administration.post('/admin/storage-backend/retry', async (c) => c.json(await retryStorageMove(requireUser(c))));
administration.put('/admin/limits', async (c) => {
  const user = requireUser(c);
  const r = await saveLimits(user, await parseJson(c, limitsInput));
  return c.json(r.body, r.status);
});
administration.put('/admin/settings', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  const r = await saveInstance(user, await parseJson(c, instanceInput));
  return c.json(r.body, r.status);
});
/** Only checks the stored connection, does not send a message. */
administration.post('/admin/smtp/verify', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  await hit(`smtp-verify:${user.id}`, 3, 60_000);
  const s = smtpOf(await getInstance());
  if (!s.enabled) throw unprocessable('Aktiviere und speichere zuerst den E-Mail-Versand.');
  const transport = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === 'tls',
    requireTLS: s.security === 'starttls',
    auth: s.user ? { user: s.user, pass: s.password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  try {
    await transport.verify();
    return c.json({ ok: true });
  } catch {
    throw unprocessable('Die SMTP-Verbindung ist fehlgeschlagen. Prüfe Server, Port, Verschlüsselung und Zugangsdaten.');
  } finally {
    transport.close();
  }
});
/**
 * ADR 0221/0222: Checks the IMAP connection and the folder (does not read mails) – with the information from
 * the form (without password: the saved one) or the saved one.
 */
administration.post('/admin/imap/verify', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  await hit(`imap-verify:${user.id}`, 10, 60_000);
  const body = c.req.header('content-type')?.includes('json') ? await parseJson(c, imapVerifyInput) : {};
  const saved = imapOf(await getInstance());
  const s = body.imap ? { ...body.imap, password: body.imap.password || saved.password } : saved;
  if (!s.host || !s.user) throw unprocessable('Bitte Server und Benutzername angeben.');
  const { ImapFlow } = await import('imapflow');
  const { imapClient, imapProblem } = await import('../intake/mail.js');
  const conn = { host: s.host, port: s.port, secure: s.security === 'tls', starttls: s.security === 'starttls', allowSelfSigned: !!s.allowSelfSigned, user: s.user, password: s.password ?? '' };
  const client = imapClient(ImapFlow, conn);
  client.on('error', () => {});
  try {
    await client.connect();
    const status = await client.status(s.mailbox, { messages: true, unseen: true });
    if (!status) throw Object.assign(new Error('mailbox'), { code: 'NotFound' });
    return c.json({ ok: true, messages: status.messages ?? 0, unseen: status.unseen ?? 0 } satisfies ImapVerifyDto);
  } catch (err) {
    const p = imapProblem(err, { host: s.host, port: s.port, mailbox: s.mailbox, secure: conn.secure });
    const text = p.message.split(s.password || '\u0000').join('***');
    return c.json({ ok: false, step: p.step, message: text, code: p.code } satisfies ImapVerifyDto);
  } finally {
    await client.logout().catch(() => {});
  }
});
administration.get('/admin/users', async (c) => {
  requireAdminScope(requireUser(c), 'users');
  const items = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      isInstanceAdmin: schema.user.isInstanceAdmin,
      adminScopes: schema.user.adminScopes,
      updatedAt: schema.user.updatedAt,
    })
    .from(schema.user)
    .orderBy(schema.user.name);
  return c.json({ items });
});
const userAction = z.object({ opId: opIdSchema, expectedVersion: z.string().datetime() });
administration.post('/admin/users/:id/login-block', async c => {
  const actor = requireUser(c);
  requireInstanceAdmin(actor);
  const result = await users.blockLogin(actor, c.req.param('id'), await parseJson(c, userAction.extend({ blocked: z.boolean() })));
  return c.json(result.body, result.status);
});
administration.get('/admin/users/:id/details', async c => c.json(await users.userDetail(requireUser(c), c.req.param('id'))));
administration.put('/admin/users/:id/profile', async c => {
  const actor = requireUser(c); requireInstanceAdmin(actor);
  const r = await saveProfile(actor, await parseJson(c, profileInput), c.req.param('id')); return c.json(r.body, r.status);
});
administration.get('/admin/users/:id/teams', async c => c.json(await users.userTeams(requireUser(c), c.req.param('id'))));
administration.put('/admin/users/:id/teams/:team', async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  if (!z.string().uuid().safeParse(c.req.param('team')).success) throw unprocessable('Ungültiges Team.');
  const r = await users.setUserTeam(actor, c.req.param('id'), c.req.param('team'), await parseJson(c, adminTeamMemberInput)); return c.json(r.body, r.status);
});
for (const action of ['password-mail', 'end-sessions', 'email-change'] as const) administration.post('/admin/users/:id/' + action, async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  await hit('admin-user:' + actor.id + ':' + c.req.param('id') + ':' + action, 5, 60000);
  const id = c.req.param('id')!;
  const r = action === 'email-change' ? await users.requestEmailChange(actor, id, await parseJson(c, adminEmailInput)) : await (action === 'password-mail' ? users.resetMail : users.endSessions)(actor, id, await parseJson(c, userAction));
  return c.json(r.body, r.status);
});
administration.patch('/admin/users/:id/workspaces/:wid', async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  if (!z.string().uuid().safeParse(c.req.param('wid')).success) throw unprocessable('Ungültige Arbeitsgruppe.');
  const r = await updateMember(actor, c.req.param('wid'), c.req.param('id'), await parseJson(c, updateMemberInput), true); return c.json(r.body, r.status);
});
administration.delete('/admin/users/:id/workspaces/:wid', async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  if (!z.string().uuid().safeParse(c.req.param('wid')).success) throw unprocessable('Ungültige Arbeitsgruppe.');
  const r = await removeMember(actor, c.req.param('wid'), c.req.param('id'), 'admin', (await parseJson(c, z.object({ opId: opIdSchema }))).opId, true); return c.json(r.body, r.status);
});
administration.get('/admin/users/:id/workspaces', async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  return c.json(await adminUserWorkspaces(actor, c.req.param('id')));
});
administration.post('/admin/users/:id/workspaces', async c => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  const r = await assignUserWorkspace(actor, c.req.param('id'), await parseJson(c, assignUserWorkspaceInput));
  return c.json(r.body, r.status);
});
administration.put('/admin/users/:id', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  const r = await saveAdminRole(user, c.req.param('id'), await parseJson(c, adminUserInput));
  return c.json(r.body, r.status);
});
administration.put('/me/profile', async (c) => {
  const r = await saveProfile(requireUser(c), await parseJson(c, profileInput));
  return c.json(r.body, r.status);
});
administration.get('/appearance/:kind/:id', async (c) => {
  const scope = await brandScope(requireUser(c), c.req.param('kind'), c.req.param('id'), false);
  return c.json(await brandingDto(scope));
});
/** ADR 0248: cover picture of a project (effective, inherited) – private cache, versioned URL from the DTO */
administration.get('/appearance/:kind/:id/cover', async (c) => {
  const kind = c.req.param('kind');
  if (kind !== 'project' && kind !== 'workspace') throw notFound();
  const scope = await brandScope(requireUser(c), kind, c.req.param('id'), false);
  const cover = await effectiveCover(scope);
  if (!cover) throw notFound();
  // Only bundled public photos; project access has already been checked above.
  if ('url' in cover) return new Response(null, { status: 302, headers: { location: cover.url, 'cache-control': 'private, no-cache' } });
  return new Response(new Uint8Array(cover.bytes), { headers: { 'content-type': cover.type, 'cache-control': kind === 'workspace' ? 'private, no-cache' : 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
});
administration.put('/appearance/:kind/:id', async (c) => {
  const user = requireUser(c),
    kind = c.req.param('kind'),
    id = c.req.param('id');
  const scope = await brandScope(user, kind, id, true);
  const r = await saveBrand(user, scope, await parseJson(c, brandingInput), (tx) => brandScope(user, kind, id, true, tx));
  return c.json(r.body, r.status);
});
administration.get('/workspaces/:wid/teams', async (c) => {
  const wid = c.req.param('wid');
  await requireWorkspace(requireUser(c), wid, 'admin');
  const rows = await db.select({ team: schema.team, binding: schema.scimGroup.teamId })
    .from(schema.team).leftJoin(schema.scimGroup, eq(schema.scimGroup.teamId, schema.team.id))
    .where(eq(schema.team.workspaceId, wid)).orderBy(schema.team.name);
  return c.json({ items: rows.map(({ team, binding }) => binding ? { ...team, scimManaged: true } : team) });
});
administration.put('/workspaces/:wid/teams', async (c) => {
  const wid = c.req.param('wid'),
    user = requireUser(c);
  await requireWorkspace(user, wid, 'admin');
  const r = await saveTeam(user, wid, await parseJson(c, teamInput));
  return c.json(r.body, r.status);
});
administration.get('/workspaces/:wid/teams/:id/appearance', async (c) => {
  return c.json(await brandingDto(await teamBrandScope(requireUser(c), c.req.param('wid'), c.req.param('id'))));
});
administration.put('/workspaces/:wid/teams/:id/appearance', async (c) => {
  const user = requireUser(c),
    wid = c.req.param('wid'),
    id = c.req.param('id');
  const scope = await teamBrandScope(user, wid, id);
  const r = await saveBrand(user, scope, await parseJson(c, brandingInput), (tx) => teamBrandScope(user, wid, id, tx));
  return c.json(r.body, r.status);
});
administration.get('/projects/:id/design-teams', async (c) => {
  const { project } = await requireProject(requireUser(c), c.req.param('id'), 'lead');
  const items = await Promise.all(
    (await getTeams(db, project.workspaceId))
      .filter((t) => !t.archived && t.projectIds.includes(project.id))
      .map(async (t) => {
        const d = await brandingDto({ key: `team:${t.id}`, workspaceId: project.workspaceId });
        // AF27: `own` shows which values the team sets itself (origin in the preview)
        return { id: t.id, name: t.name, effective: d.effective, own: d.branding };
      }),
  );
  return c.json({ items });
});
/**
 * Project metadata of own memberships only; no new portfolio view. 0.331: with state (active, archived, trash);
 * projects in the trash only for management (as in the lobby, ADR 0125).
 */
administration.get('/workspaces/:wid/design-projects', async (c) => {
  const user = requireUser(c),
    wid = c.req.param('wid');
  await requireWorkspace(user, wid, 'admin');
  const rows = await db
    .select({ id: schema.project.id, name: schema.project.name, role: schema.projectMember.role, version: schema.project.version, archivedAt: schema.project.archivedAt, trashedAt: schema.project.trashedAt })
    .from(schema.project)
    .innerJoin(schema.projectMember, and(eq(schema.projectMember.projectId, schema.project.id), eq(schema.projectMember.userId, user.id)))
    .where(eq(schema.project.workspaceId, wid))
    .orderBy(schema.project.name);
  const items = rows
    .filter((r) => !r.trashedAt || r.role === 'lead')
    .map((r) => ({ id: r.id, name: r.name, role: r.role, version: r.version, state: r.trashedAt ? ('trashed' as const) : r.archivedAt ? ('archived' as const) : ('active' as const), purgeOn: r.trashedAt ? purgeOn(r.trashedAt) : null }));
  return c.json({ items });
});

/* ADR 0302: security alerts */
administration.get('/admin/security-alerts', async (c) => c.json(await alerts.alertsDto(requireUser(c))));
administration.put('/admin/security-alerts', async (c) => c.json(await alerts.saveAlerts(requireUser(c), await parseJson(c, securityAlertsInput))));
administration.post('/admin/security-alerts/test', async (c) => {
  const user = requireUser(c);
  await hit(`alert-test:${user.id}`, 3, 60_000);
  return c.json(await alerts.testAlert(user));
});
