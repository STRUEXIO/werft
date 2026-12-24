import { and, eq, isNull, sql } from 'drizzle-orm';
import { todayIn } from '@werft/domain';
import type { FullSearchQuery } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import { config } from '../../app/config.js';
import { db, schema as s } from '../../platform/db/index.js';
import { currentRequest } from '../../platform/request.js';
import { FULL_ACCESS, restrictedProjects, seesStructure, type Access } from '../access/service.js';
import { areaScope, type AreaScope } from '../areas/service.js';
import { requireProject } from '../projects/policy.js';
import { apiOpenWorkspace } from '../policies/rules.js';
import { canReadPeople } from '../people/service.js';

export interface SearchProject {
  project: typeof s.project.$inferSelect; role: string; access: Access; people: boolean;
}
export interface SearchContext { actorId: string; projects: SearchProject[]; area: AreaScope }

/** Membership, expiry, private areas and preview mode apply before any search/filter metadata is read. */
export async function searchContext(actor: SessionUser, query: FullSearchQuery): Promise<SearchContext> {
  if (currentRequest()?.viewAs && !query.project) throw notFound();
  const scoped = query.project ? await requireProject(actor, query.project) : null;
  const rows = await db.select({ project: s.project, role: s.projectMember.role }).from(s.project)
    .innerJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, actor.id)))
    .innerJoin(s.workspaceMember, and(eq(s.workspaceMember.workspaceId, s.project.workspaceId), eq(s.workspaceMember.userId, actor.id)))
    .innerJoin(s.workspace, eq(s.workspace.id, s.project.workspaceId))
    .where(and(isNull(s.workspace.archivedAt), isNull(s.project.trashedAt), query.project ? undefined : isNull(s.project.archivedAt), eq(s.workspaceMember.suspended, false), apiOpenWorkspace(s.project.workspaceId),
      query.project ? eq(s.project.id, query.project) : undefined, query.workspace ? eq(s.project.workspaceId, query.workspace) : undefined,
      sql`(${s.projectMember.role} <> 'guest' or (coalesce(${s.project.settings}->>'externalLock','') = '' and (${s.projectMember.guestUntil} is null or ${s.projectMember.guestUntil} >= ${todayIn(config.timeZone)})))`));
  const restricted = scoped ? new Map([[scoped.project.id, scoped.access]]) : await restrictedProjects(db, actor.id);
  const projects = rows.map(r => {
    const access = restricted.get(r.project.id) ?? FULL_ACCESS, role = scoped?.role ?? r.role;
    return { ...r, role, access, people: canReadPeople({ actor, role, access }, r.project.settings) };
  });
  if (query.area && query.project && query.area !== 'allgemein') {
    const id = query.area.replace(/!$/, '');
    const p = projects[0];
    const [area] = await db.select({ id: s.area.id }).from(s.area).where(and(eq(s.area.projectId, query.project), eq(s.area.id, id)));
    if (!p || !area || !seesStructure(p.access, id)) throw notFound();
  }
  return { actorId: actor.id, projects, area: query.project ? await areaScope(db, query.project, query.area) : undefined };
}
