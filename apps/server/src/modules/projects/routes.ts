import { projectSnapshot } from './snapshot.js';
import { fileRecord } from './fileRecord.js';
import { audit } from '../../platform/audit.js';
import { removalApprovals } from '../approvals/runs.js';
import { previewHandover } from '../tasks/service.js';
import { explainAccess } from '../access/why.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { addProjectMemberInput, addProjectMembersInput, createProjectInput, grantTaskInput, inviteGuestInput, opIdSchema, updateGuestInput, type ForMeDto, type NextStepsDto, type ProjectSignalsDto, OVERVIEW_CARDS, type OverviewCard,
  restoreGuestInput, updateProjectInput, updateProjectMemberInput, favoriteInput, createLobbyFolderInput, updateLobbyFolderInput, placeProjectInput, trashProjectInput, purgeProjectInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { forbidden, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { and, eq, sql } from 'drizzle-orm';
import { requireWorkspace } from '../workspaces/policy.js';
import { requireProject } from './policy.js';
import * as repo from './repository.js';
import * as service from './service.js';
import * as guests from './guests.js';
import * as pendingInvitations from './invitations.js';
import * as folders from './folders.js';
import * as trash from './trash.js';
import { projectWorkspaceInput } from '@werft/contracts';
import { movePreview, moveWorkspace } from './workspaceMove.js';
import { exportProject } from './export.js';
import * as teams from './teams.js';
import { toolAudience } from './tools.js';
import { PROJECT_TOOLS, type ProjectTool } from '@werft/domain';
import { notFound } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import { myOpenTasks } from '../tasks/repository.js';
import { pending as pendingApprovals } from '../approvals/service.js';
import { waitingCount as intakeWaiting } from '../intake/service.js';
import { nextSteps } from '../steps/service.js';
import { projectSignals } from '../signals/service.js';
import { areaScope } from '../areas/service.js';
import { badRequest } from '../../app/errors.js';

export const projects = new Hono<AppEnv>();
const opBody = z.object({ opId: opIdSchema });

/**
 * ADR 0250: “last active” for the membership cards – only the calendar day of the recent change in the project,
 * only for members and management (not for guests), no content.
 */
projects.get('/projects/:pid/members/activity', async (c) => {
  const actor = requireUser(c);
  const { project, role } = await requireProject(actor, c.req.param('pid'));
  if (role === 'guest') return c.json({ items: [] });
  const rows = await db
    .select({ userId: schema.event.actorId, last: sql<string>`max(${schema.event.createdAt})` })
    .from(schema.event)
    .innerJoin(schema.projectMember, and(eq(schema.projectMember.projectId, project.id), eq(schema.projectMember.userId, schema.event.actorId)))
    .where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, project.id)))
    .groupBy(schema.event.actorId);
  return c.json({ items: rows.filter((r) => r.userId).map((r) => ({ userId: r.userId!, lastActiveDay: new Date(r.last).toISOString().slice(0, 10) })) });
});

projects.get('/projects/:pid/pending-members', async c => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  return c.json({ items: await pendingInvitations.list(project.workspaceId, project.id, actor.id) });
});
for (const method of ['put', 'delete'] as const) projects[method]('/projects/:pid/pending-members/:iid', async c => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  const { opId } = await parseJson(c, opBody);
  const id = z.string().uuid().safeParse(c.req.param('iid'));
  if (!id.success) throw notFound();
  const r = await pendingInvitations.change(actor, project.workspaceId, project.id, id.data, method === 'put', opId);
  return c.json(r.body, r.status);
});

projects.get('/projects/:pid/workspace-preview', async c => {
  await requireProject(requireUser(c), c.req.param('pid'), 'lead');
  const query = projectWorkspaceInput.pick({ sourceId: true, targetId: true }).safeParse({ sourceId: c.req.query('sourceId'), targetId: c.req.query('targetId') });
  if (!query.success) throw badRequest('Bitte gültige Arbeitsgruppen wählen.');
  return c.json(await movePreview(requireUser(c), c.req.param('pid'), query.data.sourceId, query.data.targetId));
});
projects.post('/projects/:pid/workspace', async c => {
  await requireProject(requireUser(c), c.req.param('pid'), 'lead');
  const r = await moveWorkspace(requireUser(c), c.req.param('pid'), await parseJson(c, projectWorkspaceInput));
  return c.json(r.body, r.status);
});

projects.get('/workspaces/:wid/projects', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  return c.json({ items: await repo.projectCards(db, c.req.param('wid'), user.id, c.req.query('archived') === '1') });
});

/** P24: timeline of the lobby (ranges and milestones of own projects) */
projects.get('/workspaces/:wid/portfolio', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  return c.json(await repo.portfolio(db, c.req.param('wid'), user.id));
});

/** Every active workspace member is allowed to create projects and will lead them */
projects.post('/workspaces/:wid/projects', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  const input = await parseJson(c, createProjectInput);
  const r = await service.createProject(user, c.req.param('wid'), input);
  return c.json(r.body, r.status);
});

/** 0.322 (ADR 0322): own image of the project status – only who sees the project status; versioned URL from the DTO */
projects.get('/projects/:pid/status-image', async (c) => {
  const user = requireUser(c);
  const { project, role, access } = await requireProject(user, c.req.param('pid'));
  if (!repo.toProjectDto(project, role, access).health?.imageUrl?.startsWith('/api/')) throw notFound();
  const [img] = await db.select().from(schema.projectStatusImage).where(eq(schema.projectStatusImage.projectId, project.id));
  if (!img) throw notFound();
  return new Response(new Uint8Array(img.bytes), { headers: { 'content-type': img.type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
});

projects.get('/projects/:pid', async (c) => {
  const user = requireUser(c);
  const { project, role, access } = await requireProject(user, c.req.param('pid'));
  return c.json(repo.toProjectDto(project, role, access));
});

async function requireToolManager(user: ReturnType<typeof requireUser>, projectId: string) {
  const ctx = await requireProject(user, projectId);
  if (ctx.role !== 'lead' && (ctx.role !== 'member' || !repo.delegatedTools(await repo.membership(db, projectId, user.id)))) throw forbidden();
  return ctx;
}
projects.get('/projects/:pid/tools/:tool/audience', async (c) => {
  const { project, role } = await requireToolManager(requireUser(c), c.req.param('pid'));
  const tool = c.req.param('tool') as ProjectTool;
  if (!(PROJECT_TOOLS as readonly string[]).includes(tool)) throw notFound();
  const audience = await toolAudience(project.id, tool);
  return c.json(role === 'lead' ? audience : { ...audience, hiddenNames: [] });
});

projects.get('/projects/:pid/snapshot', async (c) => {
  const user = requireUser(c);
  return c.json(await projectSnapshot(user, c.req.param('pid')));
});

projects.get('/projects/:pid/members/:uid/avatar', async c => {
  const { project } = await requireProject(requireUser(c), c.req.param('pid'));
  const avatar = await service.memberAvatar(project.workspaceId, project.id, c.req.param('uid'));
  return c.body(new Uint8Array(avatar.bytes), 200, { 'Content-Type': avatar.mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
});

projects.patch('/projects/:pid', async (c) => {
  const user = requireUser(c);
  const { role } = await requireToolManager(user, c.req.param('pid'));
  const input = await parseJson(c, updateProjectInput);
  const r = await service.updateProject(user, c.req.param('pid'), role, input);
  return c.json(r.body, r.status);
});

/** ADR 0122: Personal Favorite (Lobby) */
projects.put('/projects/:pid/favorite', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'));
  const r = await service.setFavorite(user, project.workspaceId, project.id, await parseJson(c, favoriteInput));
  return c.json(r.body, r.status);
});

/** ADR 0124: personal lobby folder – only your own lobby, no rights */
projects.get('/workspaces/:wid/lobby-folders', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  return c.json({ items: await folders.listFolders(c.req.param('wid'), user.id) });
});
projects.post('/workspaces/:wid/lobby-folders', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  const r = await folders.createFolder(user, c.req.param('wid'), await parseJson(c, createLobbyFolderInput));
  return c.json(r.body, r.status);
});
projects.patch('/workspaces/:wid/lobby-folders/:id', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  const r = await folders.updateFolder(user, c.req.param('wid'), c.req.param('id'), await parseJson(c, updateLobbyFolderInput));
  return c.json(r.body, r.status);
});
projects.post('/workspaces/:wid/lobby-folders/:id/dissolve', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'), 'guest');
  const { opId } = await parseJson(c, opBody);
  const r = await folders.dissolveFolder(user, c.req.param('wid'), c.req.param('id'), opId);
  return c.json(r.body, r.status);
});
projects.put('/projects/:pid/place', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'));
  const r = await folders.placeProject(user, project.workspaceId, project.id, await parseJson(c, placeProjectInput));
  return c.json(r.body, r.status);
});

/** ADR 0125: Trash – only the line; in the Trash no one else sees the project */
projects.get('/workspaces/:wid/trash', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json({ items: await trash.trashed(c.req.param('wid'), user.id), retentionDays: trash.retentionDays() });
});
projects.post('/projects/:pid/trash', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const r = await trash.moveToTrash(user, project.id, await parseJson(c, trashProjectInput));
  return c.json(r.body, r.status);
});
projects.post('/projects/:pid/untrash', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const { opId } = await parseJson(c, opBody);
  const r = await trash.restoreFromTrash(user, project.id, opId);
  return c.json(r.body, r.status);
});
projects.get('/projects/:pid/delete-preview', async (c) => {
  const { project, access } = await requireProject(requireUser(c), c.req.param('pid'), 'lead');
  return c.json({ ...await trash.deletePreview(project.id), canExportJson: access.full });
});
projects.get('/projects/:pid/file-record.zip', async (c) => {
  const actor = requireUser(c);
  const { project, access } = await requireProject(actor, c.req.param('pid'), 'lead');
  const record = await fileRecord(project.id, access, c.req.raw.signal);
  await audit(db, { action: 'export.project', actorId: actor.id, workspaceId: project.workspaceId, projectId: project.id,
    detail: { format: 'file-record-v1', count: record.count } }).catch(async error => {
      await record.body.cancel();
      throw error;
    });
  return new Response(record.body, { headers: {
    'content-length': String(record.size),
    'content-type': 'application/zip', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-disposition': `attachment; filename="Werft-${project.id}.zip"`,
  } });
});
projects.get('/projects/:pid/export.json', async (c) => {
  const { project, access } = await requireProject(requireUser(c), c.req.param('pid'), 'lead');
  // The legacy JSON includes project-wide data and cannot filter private areas.
  if (!access.full) throw forbidden('Für den vollständigen JSON-Export fehlt der Zugriff auf alle Bereiche.');
  const body = JSON.stringify(await exportProject(project.id), null, 2);
  await audit(db, { action: 'export.project', actorId: requireUser(c).id, workspaceId: project.workspaceId, projectId: project.id, detail: { format: 'json' } });
  const file = `${project.key}-${new Date().toISOString().slice(0, 10)}.json`;
  return c.body(body, 200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${file}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
});
/** Definitively delete – addressed via the workgroup so that the repetition delivers the saved result */
projects.post('/workspaces/:wid/trash/:pid/purge', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  const input = await parseJson(c, purgeProjectInput);
  const r = await trash.purgeProject({ id: user.id, workspaceId: c.req.param('wid'), confirmName: input.confirmName }, c.req.param('pid'), input.opId);
  return c.json(r.body, r.status);
});

projects.post('/projects/:pid/members', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const input = await parseJson(c, addProjectMemberInput);
  const r = await service.addMember(user, project.workspaceId, project.id, input);
  return c.json(r.body, r.status);
});

/** Audit 0.36 F02: Team from the perspective of the project (preview) and several people at once */
projects.get('/projects/:pid/teams', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  return c.json({ items: await teams.projectTeams(db, project.workspaceId, project.id) });
});

projects.post('/projects/:pid/members/bulk', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const r = await teams.addMembers(user, project.workspaceId, project.id, await parseJson(c, addProjectMembersInput));
  return c.json(r.body, r.status);
});

projects.put('/projects/:pid/teams/:tid/seen', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const { opId } = await parseJson(c, opBody);
  const r = await teams.dismissTeam(user, project.workspaceId, project.id, c.req.param('tid'), opId);
  return c.json(r.body, r.status);
});

/** ADR 0103: “Why does this person have access?” – Project management for everyone, otherwise only for himself */
projects.get('/projects/:pid/members/:uid/access', async (c) => {
  const user = requireUser(c);
  const { project, role } = await requireProject(user, c.req.param('pid'));
  const uid = c.req.param('uid');
  if (role !== 'lead' && uid !== user.id) throw notFound();
  return c.json(await explainAccess(project.id, uid, role === 'lead'));
});

/** ADR 0169 (W4): Preview before removal – only line (or the person himself when leaving) */
projects.get('/projects/:pid/members/:uid/removal', async (c) => {
  const user = requireUser(c);
  const { project, role, access } = await requireProject(user, c.req.param('pid'));
  const uid = c.req.param('uid');
  if (role !== 'lead' && uid !== user.id) throw notFound();
  const preview = await teams.removalPreview(project.workspaceId, project.id, uid);
  // Team name only for the lead
  if (role !== 'lead') return c.json({ ...preview, viaTeams: [] });
  const approvals = await removalApprovals(project.id, uid, access);
  const handover = uid === user.id ? undefined : await previewHandover(project.id, uid, access);
  return c.json({ ...preview, approvals, handover });
});

projects.patch('/projects/:pid/members/:uid', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  const input = await parseJson(c, updateProjectMemberInput);
  const r = await service.updateMember(user, project.workspaceId, project.id, c.req.param('uid'), input);
  return c.json(r.body, r.status);
});

projects.delete('/projects/:pid/members/:uid', async (c) => {
  const user = requireUser(c);
  const { project, role } = await requireProject(user, c.req.param('pid'));
  const { opId, transfer } = await parseJson(c, opBody.extend({
    transfer: z.object({ replacement: z.string().min(1).max(100), signature: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  }));
  const r = await service.removeMember(user, project.workspaceId, project.id, c.req.param('uid'), role, opId, transfer);
  return c.json(r.body, r.status);
});

/** W13 (basic): “Your next steps” – own open tasks and approvals waiting for you */
projects.get('/projects/:pid/for-me', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const tasks = await myOpenTasks(db, ctx.projectId, ctx.actor.id, ctx.access);
  const approvals = (await pendingApprovals(db, ctx.projectId, ctx.access, undefined, ctx.actor.id)).items.map(({ approverId: _a, ...x }) => x);
  return c.json({ tasks, approvals } satisfies ForMeDto);
});

/** ADR 0250: counters on the tabs “Entrance” and “Releases” – only what is waiting for me */
projects.get('/projects/:pid/waiting', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const approvals = (await pendingApprovals(db, ctx.projectId, ctx.access, undefined, ctx.actor.id)).items.length;
  return c.json({ intake: await intakeWaiting(ctx), approvals });
});

/** Project Island W12: reasoned next steps (overview, guest entry); `area` like the area bar */
projects.get('/projects/:pid/next-steps', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const today = c.req.query('today') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw badRequest('Bitte das heutige Datum angeben (today=JJJJ-MM-TT).');
  const scope = await areaScope(db, ctx.projectId, c.req.query('area'));
  return c.json({ items: await nextSteps(db, ctx, today, scope) } satisfies NextStepsDto);
});

/** 0.155 (ADR 0157): Signals of the tools for the overview – same rights and ranges as the tools */
projects.get('/projects/:pid/signals', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const today = c.req.query('today') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw badRequest('Bitte das heutige Datum angeben (today=JJJJ-MM-TT).');
  const scope = await areaScope(db, ctx.projectId, c.req.query('area'));
  // G156-01: additional parts of a card (`card` + `offset`) – same stock, same rights
  const card = c.req.query('card');
  const offset = Number(c.req.query('offset') ?? 0);
  const page = card && (OVERVIEW_CARDS as readonly string[]).includes(card) && Number.isInteger(offset) && offset >= 0 ? { card: card as OverviewCard, offset } : undefined;
  return c.json((await projectSignals(ctx, today, scope, page)) satisfies ProjectSignalsDto);
});

/* ---------- Guests (P15) – only the project management ---------- */

projects.get('/projects/:pid/guests', async (c) => {
  const user = requireUser(c);
  const { project } = await requireProject(user, c.req.param('pid'), 'lead');
  return c.json(await guests.guests(project.id, project.workspaceId));
});

projects.post('/projects/:pid/guests', async (c) => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  const input = await parseJson(c, inviteGuestInput);
  const r = await guests.inviteGuest({ actor, workspaceId: project.workspaceId, projectId: project.id }, project.name, input);
  return c.json(r.body, r.status);
});

projects.patch('/projects/:pid/guests/:uid', async (c) => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  const r = await guests.updateGuest({ actor, workspaceId: project.workspaceId, projectId: project.id }, c.req.param('uid'), await parseJson(c, updateGuestInput));
  return c.json(r.body, r.status);
});

/** W10: Extended guest access (project management) */
projects.post('/projects/:pid/guests/:uid/restore', async (c) => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  const r = await guests.extendGuest({ actor, workspaceId: project.workspaceId, projectId: project.id }, c.req.param('uid'), await parseJson(c, restoreGuestInput));
  return c.json(r.body, r.status);
});

/** P21: Release/withdraw task for a guest (project management) */
projects.put('/projects/:pid/guests/:uid/tasks/:tid', async (c) => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  const tid = c.req.param('tid');
  if (!/^[0-9a-f-]{36}$/.test(tid)) throw notFound();
  const r = await guests.grantTask({ actor, workspaceId: project.workspaceId, projectId: project.id }, c.req.param('uid'), tid, await parseJson(c, grantTaskInput));
  return c.json(r.body, r.status);
});

projects.delete('/projects/:pid/guest-invitations/:iid', async (c) => {
  const actor = requireUser(c);
  const { project } = await requireProject(actor, c.req.param('pid'), 'lead');
  if (!/^[0-9a-f-]{36}$/.test(c.req.param('iid'))) throw notFound();
  const { opId } = await parseJson(c, opBody);
  const r = await guests.withdrawInvitation({ actor, workspaceId: project.workspaceId, projectId: project.id }, c.req.param('iid'), opId);
  return c.json(r.body, r.status);
});
