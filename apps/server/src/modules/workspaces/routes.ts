import { Hono } from 'hono';
import { z } from 'zod';
import {
  acceptInvitationInput,
  createInvitationInput,
  createWorkspaceInput,
  opIdSchema,
  updateMemberInput,
  updateWorkspaceInput,
  deleteWorkspaceInput,
} from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { jsonWithCookies } from '../../app/http.js';
import { AppError, notFound, parseJson, unprocessable } from '../../app/errors.js';
import { auth } from '../../platform/auth.js';
import { db, schema } from '../../platform/db/index.js';
import { and, asc, eq } from 'drizzle-orm';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { signupContext } from '../../platform/setup.js';
import * as repo from './repository.js';
import { requireAdminScope, requireInstanceAdmin, requireWorkspace } from './policy.js';
import * as service from './service.js';
import * as lifecycle from './lifecycle.js';

/**
 * Routen: prüfen Format und Anmeldung, rufen einen Anwendungsfall und übersetzen das Ergebnis in HTTP
 * (Leitlinie, Seite 3). Rechte prüft die Route über `policy.ts` VOR jedem Anwendungsfall – auch vor
 * Wiederholungen derselben opId.
 */
export const workspaces = new Hono<AppEnv>();

const opBody = z.object({ opId: opIdSchema });

workspaces.get('/workspaces/:wid/delete-preview', async c => {
  return c.json(await lifecycle.deletePreview(requireUser(c), c.req.param('wid')));
});
workspaces.post('/workspaces/:wid/purge', async c => {
  const r = await lifecycle.purgeWorkspace(requireUser(c), c.req.param('wid'), await parseJson(c, deleteWorkspaceInput));
  return c.json(r.body, r.status);
});

workspaces.get('/workspaces', async (c) => {
  const user = requireUser(c);
  return c.json({ items: await repo.workspacesOfUser(db, user.id) });
});

/** Instanzverwaltung: nur Namen und Kürzel, keine Inhalte */
workspaces.get('/admin/workspaces', async (c) => {
  const user = requireUser(c);
  if (!user.adminScopes?.includes('workspaces')) requireAdminScope(user, 'users');
  return c.json({ items: await repo.allWorkspaces(db) });
});

workspaces.post('/workspaces', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  const input = await parseJson(c, createWorkspaceInput);
  const r = await service.createWorkspace(user, input);
  return c.json(r.body, r.status);
});

workspaces.get('/workspaces/:wid', async (c) => {
  const user = requireUser(c);
  const { workspace, role } = await requireWorkspace(user, c.req.param('wid'), 'guest');
  return c.json(repo.toWorkspaceDto(workspace, role));
});

workspaces.patch('/workspaces/:wid', async (c) => {
  const user = requireUser(c);
  const { role } = await requireWorkspace(user, c.req.param('wid'), 'admin');
  const input = await parseJson(c, updateWorkspaceInput);
  const r = await service.updateWorkspace(user, c.req.param('wid'), role, input);
  return c.json(r.body, r.status);
});

/** ADR 0103: Teams der Arbeitsgruppe zum Auswählen (Fachrolle → Team) – Name und Größe, keine Personen */
workspaces.get('/workspaces/:wid/team-names', async (c) => {
  const user = requireUser(c);
  const { role } = await requireWorkspace(user, c.req.param('wid'));
  if (role === 'guest') return c.json({ items: [] });
  const rows = await db.select({ id: schema.team.id, name: schema.team.name, memberIds: schema.team.memberIds }).from(schema.team).where(and(eq(schema.team.workspaceId, c.req.param('wid')), eq(schema.team.archived, false))).orderBy(asc(schema.team.name));
  return c.json({ items: rows.map((r) => ({ id: r.id, name: r.name, size: r.memberIds.length })) });
});

workspaces.get('/workspaces/:wid/members', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json(await service.membersSnapshot(c.req.param('wid')));
});

workspaces.patch('/workspaces/:wid/members/:uid', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'admin');
  const input = await parseJson(c, updateMemberInput);
  const r = await service.updateMember(user, c.req.param('wid'), c.req.param('uid'), input);
  return c.json(r.body, r.status);
});

workspaces.delete('/workspaces/:wid/members/:uid', async (c) => {
  const user = requireUser(c);
  const { role } = await requireWorkspace(user, c.req.param('wid'));
  const { opId } = await parseJson(c, opBody);
  const r = await service.removeMember(user, c.req.param('wid'), c.req.param('uid'), role, opId);
  return c.json(r.body, r.status);
});

workspaces.get('/workspaces/:wid/invitations', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'admin');
  return c.json(await service.invitationsSnapshot(c.req.param('wid')));
});

workspaces.post('/workspaces/:wid/invitations', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'admin');
  const input = await parseJson(c, createInvitationInput);
  const r = await service.invite(user, c.req.param('wid'), input);
  return c.json(r.body, r.status);
});

workspaces.post('/workspaces/:wid/invitations/:iid/send', async c => {
  const user = requireUser(c), wid = c.req.param('wid'), iid = c.req.param('iid');
  await requireWorkspace(user, wid, 'admin');
  if (!/^[0-9a-f-]{36}$/.test(iid)) throw notFound();
  const input = await parseJson(c, z.object({ opId: opIdSchema, token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) }));
  const r = await service.sendInvitation(user, wid, iid, input);
  return c.json(r.body, r.status);
});

workspaces.delete('/workspaces/:wid/invitations/:iid', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'admin');
  if (!/^[0-9a-f-]{36}$/.test(c.req.param('iid'))) throw notFound();
  const { opId } = await parseJson(c, opBody);
  const r = await service.revokeInvitation(user, c.req.param('wid'), c.req.param('iid'), opId);
  return c.json(r.body, r.status);
});

/* ---------- Öffentlich: Einladung über den Token ---------- */

export const invitationsPublic = new Hono<AppEnv>();

invitationsPublic.get('/invitations/:token', async (c) => {
  await hit(`inv:${clientIp(c)}`, 30, 60_000);
  return c.json(await service.previewInvitation(c.req.param('token')));
});

invitationsPublic.post('/invitations/:token/accept', async (c) => {
  await hit(`inv:${clientIp(c)}`, 30, 60_000);
  const token = c.req.param('token');
  const user = c.get('user');
  if (user) return c.json(await service.acceptInvitation(token, user.id, user.email));

  // Ohne Anmeldung: nur, wenn es für die Adresse noch kein Konto gibt – dann Konto anlegen und beitreten
  const body = await parseJson(c, acceptInvitationInput);
  const row = await service.openInvitationByToken(db, token);
  if (!row) throw notFound('Diese Einladung ist ungültig, abgelaufen oder wurde schon angenommen.');
  if (await repo.userByEmail(db, row.inv.email)) {
    throw new AppError(401, 'unauthorized', 'Für diese Adresse gibt es schon ein Konto. Bitte melde dich an und nimm die Einladung dann an.');
  }
  if (!body.name || !body.password) {
    throw unprocessable('Bitte Namen und Passwort (mindestens 10 Zeichen) angeben.', {
      ...(body.name ? {} : { name: ['erforderlich'] }),
      ...(body.password ? {} : { password: ['erforderlich'] }),
    });
  }
  const res = await signupContext.run({ kind: 'invite', email: row.inv.email }, () =>
    auth.api.signUpEmail({ body: { name: body.name!, email: row.inv.email, password: body.password! }, headers: c.req.raw.headers, asResponse: true }),
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw unprocessable(err?.message ?? 'Das Konto konnte nicht angelegt werden.');
  }
  const created = (await res.json()) as { user: { id: string; email: string } };
  const result = await service.acceptInvitation(token, created.user.id, created.user.email, true);
  return jsonWithCookies(result, 201, res);
});
