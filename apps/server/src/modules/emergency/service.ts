import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { AdminProjectDto, EmergencyAccessDto, ProjectMemberDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { notify } from '../notifications/service.js';
import * as projectRepo from '../projects/repository.js';

const { project, projectMember, user, emergencyAccess } = schema;

/**
 * Emergency access (package P10, ADR 0013). Workspace admins see only names and management of the projects
 * without membership – no content (ADR 0003). If a project management is out, they can join with justification:
 * as project management, logged, visible in the course of the project and reported to the previous management.
 */
export async function allProjects(workspaceId: string, me: string): Promise<AdminProjectDto[]> {
  const rows = await db
    .select({
      p: project,
      members: sql<number>`(select count(*)::int from ${projectMember} m where m.project_id = "project"."id")`,
      leads: sql<string[]>`coalesce((select array_agg(u.name order by u.name) from ${projectMember} m join ${user} u on u.id = m.user_id where m.project_id = "project"."id" and m.role = 'lead'), '{}')`,
      joined: sql<boolean>`exists (select 1 from ${projectMember} m where m.project_id = "project"."id" and m.user_id = ${me})`,
    })
    .from(project)
    .where(eq(project.workspaceId, workspaceId))
    .orderBy(asc(project.name), asc(project.id));
  return rows.map((r) => ({ id: r.p.id, name: r.p.name, color: r.p.color, archived: !!r.p.archivedAt, members: Number(r.members), leads: r.leads ?? [], joined: !!r.joined }));
}

export async function log(workspaceId: string): Promise<EmergencyAccessDto[]> {
  const rows = await db
    .select({ e: emergencyAccess, projectName: project.name })
    .from(emergencyAccess)
    .innerJoin(project, eq(project.id, emergencyAccess.projectId))
    .where(eq(emergencyAccess.workspaceId, workspaceId))
    .orderBy(desc(emergencyAccess.createdAt))
    .limit(200);
  return rows.map((r) => ({
    id: r.e.id,
    projectId: r.e.projectId,
    projectName: r.projectName,
    userId: r.e.userId,
    userName: r.e.userName,
    reason: r.e.reason,
    createdAt: r.e.createdAt.toISOString(),
  }));
}

export async function enter(actor: SessionUser, workspaceId: string, projectId: string, input: { opId: string; reason: string }) {
  const { opId, ...request } = input;
  return runOperation<ProjectMemberDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.emergency', request: { projectId, ...request } }, 201, async (tx) => {
    const p = await projectRepo.getProject(tx, projectId, true);
    if (!p || p.workspaceId !== workspaceId) throw notFound();
    if (await projectRepo.membership(tx, projectId, actor.id)) throw unprocessable('Du bist bereits Mitglied dieses Projekts.');
    const leads = (await tx.select({ userId: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, 'lead')))).map((r) => r.userId);
    await tx.insert(emergencyAccess).values({ workspaceId, projectId, userId: actor.id, userName: actor.name, reason: input.reason });
    await tx.insert(projectMember).values({ workspaceId, projectId, userId: actor.id, role: 'lead' });
    const dto = (await projectRepo.getMemberDto(tx, projectId, actor.id))!;
    // In the course of the project visible to everyone – no one enters unnoticed
    await emitEvent(tx, {
      scope: { type: 'project', id: projectId },
      workspaceId,
      type: 'project.member.changed',
      actorId: actor.id,
      opId,
      entityId: actor.id,
      payload: dto,
      meta: { action: 'emergency', name: actor.name, excerpt: input.reason },
    });
    await notify(tx, { workspaceId, projectId, taskId: null, kind: 'emergency', actorId: actor.id, title: p.name, excerpt: input.reason, userIds: leads });
    await notifyMeChanged(tx, actor.id);
    return dto;
  });
}
