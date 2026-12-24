import { and, count, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { AddProjectMembersResultDto, MemberRemovalDto, ProjectMemberDto, ProjectTeamDto } from '@werft/contracts';
import type { ProjectRole } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { getTeams } from '../administration/repository.js';
import * as repo from './repository.js';

/**
 * Audit 0.36 F02 “Get people or team into the project”: organize teams, they do not grant rights (in German)ADR
 * 0032: The project management takes people consciously – with a preview of who comes in and in which role. The
 * takeover is unique: later team changes do not change accesses, but appear in the project only as a hint
 * ()`settings.teamSeen` Notice who has already taken over or hidden the line.
 */
const { projectMember, workspaceMember, user, project } = schema;
type Q = Tx | typeof db;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

export async function projectTeams(q: Q, workspaceId: string, projectId: string): Promise<ProjectTeamDto[]> {
  const teams = (await getTeams(q, workspaceId)).filter((t) => !t.archived);
  if (!teams.length) return [];
  const ids = [...new Set(teams.flatMap((t) => t.memberIds))];
  const people = ids.length
    ? await q
        .select({ userId: user.id, name: user.name, email: user.email, wsRole: workspaceMember.role, suspended: workspaceMember.suspended })
        .from(user)
        .innerJoin(workspaceMember, and(eq(workspaceMember.userId, user.id), eq(workspaceMember.workspaceId, workspaceId)))
        .where(inArray(user.id, ids))
    : [];
  const members = await q.select({ userId: projectMember.userId, role: projectMember.role }).from(projectMember).where(eq(projectMember.projectId, projectId));
  const [p] = await q.select({ settings: project.settings }).from(project).where(eq(project.id, projectId));
  const seen = p?.settings?.teamSeen ?? {};
  const taken = p?.settings?.teamTaken ?? {};
  // ADR 0169: previously taken over by a team, today not in the team, but still in the project
  const leftIds = [...new Set(teams.flatMap((t) => (taken[t.id] ?? []).filter((id) => !t.memberIds.includes(id) && members.some((m) => m.userId === id))))];
  const leftPeople = leftIds.length ? await q.select({ userId: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, leftIds)) : [];
  return teams.map((t) => {
    const list: ProjectTeamDto['members'] = t.memberIds
      .map((id) => people.find((x) => x.userId === id))
      .filter((x): x is (typeof people)[number] => !!x)
      .map((x) => {
        const m = members.find((y) => y.userId === x.userId);
        const status: ProjectTeamDto['members'][number]['status'] = m ? (m.role === 'lead' ? 'lead' : m.role === 'guest' ? 'guest' : 'member') : x.suspended || x.wsRole === 'guest' ? 'unavailable' : 'new';
        return { userId: x.userId, name: x.name, email: x.email, status };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
    for (const id of taken[t.id] ?? []) {
      const x = !t.memberIds.includes(id) && leftPeople.find((y) => y.userId === id);
      if (x) list.push({ userId: x.userId, name: x.name, email: x.email, status: 'left' });
    }
    const assigned = t.projectIds.includes(projectId);
    const unseen = assigned ? list.filter((m) => m.status === 'new' && !(seen[t.id] ?? []).includes(m.userId)).map((m) => m.userId) : [];
    return { id: t.id, name: t.name, assigned, members: list, unseen };
  });
}

async function markSeen(tx: Tx, projectId: string, teamId: string, userIds: string[]) {
  const [p] = await tx.select({ settings: project.settings }).from(project).where(eq(project.id, projectId)).for('update');
  if (!p) throw notFound();
  const settings = { ...(p.settings ?? {}) };
  const seen = { ...(settings.teamSeen ?? {}) };
  seen[teamId] = [...new Set([...(seen[teamId] ?? []), ...userIds])].slice(-500);
  settings.teamSeen = seen;
  // without a jump in version: only one notebook for hints, no project setting that others edit
  await tx.update(project).set({ settings }).where(eq(project.id, projectId));
}

async function markTaken(tx: Tx, projectId: string, teamId: string, userIds: string[]) {
  if (!userIds.length) return;
  const [p] = await tx.select({ settings: project.settings }).from(project).where(eq(project.id, projectId)).for('update');
  if (!p) throw notFound();
  const settings = { ...(p.settings ?? {}) };
  const taken = { ...(settings.teamTaken ?? {}) };
  taken[teamId] = [...new Set([...(taken[teamId] ?? []), ...userIds])].slice(-500);
  settings.teamTaken = taken;
  await tx.update(project).set({ settings }).where(eq(project.id, projectId));
}

/**
 * ADR 0169 (W4): Preview before removing a person – only numbers, same tables as the ways that work when
 * removing (W4)`unassignFromOpenTasks`) or remain (contributions.
 */
export async function removalPreview(workspaceId: string, projectId: string, userId: string): Promise<MemberRemovalDto> {
  const { taskAssignee, task, approval, projectShift, timeEntry, comment } = schema;
  const n = (r: { n: number }[]) => Number(r[0]?.n ?? 0);
  const open = and(eq(taskAssignee.projectId, projectId), eq(taskAssignee.userId, userId), isNull(task.completedAt), isNull(task.archivedAt));
  const openTasks = n(await db.select({ n: count() }).from(taskAssignee).innerJoin(task, eq(task.id, taskAssignee.taskId)).where(open));
  const soleAssignee = n(
    await db
      .select({ n: count() })
      .from(taskAssignee)
      .innerJoin(task, eq(task.id, taskAssignee.taskId))
      .where(and(open, sql`not exists (select 1 from ${taskAssignee} o where o.task_id = ${task.id} and o.user_id <> ${userId})`)),
  );
  const pendingApprovals = n(await db.select({ n: count() }).from(approval).where(and(eq(approval.projectId, projectId), eq(approval.approverId, userId), eq(approval.state, 'pending'))));
  const upcomingShifts = n(await db.select({ n: count() }).from(projectShift).where(and(eq(projectShift.projectId, projectId), eq(projectShift.userId, userId), gt(projectShift.startAt, new Date()), sql`${projectShift.state} <> 'cancelled'`)));
  const comments = n(await db.select({ n: count() }).from(comment).where(and(eq(comment.projectId, projectId), eq(comment.authorId, userId), isNull(comment.deletedAt))));
  const timeEntries = n(await db.select({ n: count() }).from(timeEntry).where(and(eq(timeEntry.projectId, projectId), eq(timeEntry.userId, userId))));
  const [p] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, projectId));
  const taken = p?.settings?.teamTaken ?? {};
  const teams = (await getTeams(db, workspaceId)).filter((t) => (taken[t.id] ?? []).includes(userId));
  return { openTasks, soleAssignee, pendingApprovals, upcomingShifts, comments, timeEntries, viaTeams: teams.map((t) => t.name) };
}

/** Multiple people take over at once (one team or one selection) – who does not fit, is skipped */
export async function addMembers(actor: SessionUser, workspaceId: string, projectId: string, input: { opId: string; userIds: string[]; role: ProjectRole; teamId?: string }) {
  const { opId, ...request } = input;
  return runOperation<AddProjectMembersResultDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.member.bulk', request: { projectId, ...request } }, 201, async (tx) => {
    if (!(await repo.getProject(tx, projectId, true))) throw notFound();
    const team = input.teamId ? (await getTeams(tx, workspaceId)).find((t) => t.id === input.teamId && !t.archived) : undefined;
    if (input.teamId && !team) throw notFound('Dieses Team gibt es nicht (mehr).');
    const ids = [...new Set(input.userIds)];
    const wm = await tx.select().from(workspaceMember).where(and(eq(workspaceMember.workspaceId, workspaceId), inArray(workspaceMember.userId, ids)));
    const existing = await tx.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, ids)));
    const skipped: AddProjectMembersResultDto['skipped'] = [];
    const add: string[] = [];
    for (const id of ids) {
      const w = wm.find((x) => x.userId === id);
      if (existing.some((x) => x.userId === id)) skipped.push({ userId: id, reason: 'member' });
      else if (!w) skipped.push({ userId: id, reason: 'unknown' });
      else if (w.suspended) skipped.push({ userId: id, reason: 'suspended' });
      else if (w.role === 'guest') skipped.push({ userId: id, reason: 'guest' });
      else add.push(id);
    }
    const added: ProjectMemberDto[] = [];
    if (add.length) {
      await tx.insert(projectMember).values(add.map((userId) => ({ workspaceId, projectId, userId, role: input.role })));
      for (const [i, id] of add.entries()) {
        const dto = (await repo.getMemberDto(tx, projectId, id))!;
        added.push(dto);
        // History: one entry for the whole takeover
        const meta = i === 0 ? { action: 'people-added' as const, name: team?.name, added: add } : null;
        await emitEvent(tx, { scope: scopeOf(projectId), workspaceId, type: 'project.member.changed', actorId: actor.id, opId, entityId: id, payload: dto, meta });
        await notifyMeChanged(tx, id);
      }
    }
    if (team) {
      await markSeen(tx, projectId, team.id, team.memberIds);
      // ADR 0169: who came into the project via this team – basis for “no longer in the team” (not existing ones)
      await markTaken(tx, projectId, team.id, add.filter((id) => team.memberIds.includes(id)));
    }
    return { added, skipped };
  });
}

/** Hide a hint about new team members (they remain individually addable at all times) */
export async function dismissTeam(actor: SessionUser, workspaceId: string, projectId: string, teamId: string, opId: string) {
  return runOperation<{ ok: true }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.team.seen', request: { projectId, teamId } }, 200, async (tx) => {
    const team = (await getTeams(tx, workspaceId)).find((t) => t.id === teamId);
    if (!team) throw notFound();
    await markSeen(tx, projectId, teamId, team.memberIds);
    return { ok: true as const };
  });
}
