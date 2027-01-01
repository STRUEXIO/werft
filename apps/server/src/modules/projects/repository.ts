import { projectColors, projectCovers } from '../administration/repository.js';
import { memberAvatarUrl } from './avatars.js';
import { ctxSees, seesData, restrictedProjects, stageOf, taskCondition, type Access } from '../access/service.js';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql as dsql } from 'drizzle-orm';
import { deriveProjectKey, isLinkGuestEmail, type GuestChoice, normalizeMemberTools, todayIn, uniqueProjectKey } from '@werft/domain';
import { config } from '../../app/config.js';
import { DEFAULT_DISPLAY, type FormerMemberDto, type PortfolioDto, type PortfolioRowDto, type ProjectCardDto, type ProjectDisplayDto, type ProjectDto, type ProjectHome, type ProjectMemberDto, type OverviewCard } from '@werft/contracts';
import { HIGH_RISK_SCORE, PROJECT_TOOLS, toolVisible, type ProjectRole, type ProjectTool, type ToolViewer } from '@werft/domain';
import { db, schema, type Tx } from '../../platform/db/index.js';

type Q = Tx | typeof db;
import { placesOf } from './folders.js';
import type { ProjectSettings } from './schema.js';
const { project, projectMember, user, task, projectFavorite, team } = schema;

export function toProjectDto(row: typeof project.$inferSelect, role: ProjectRole, access?: Access): ProjectDto {
  // ADR 0063: for “material from” describes `structure` the extent of release;
  const span = access ? (access.structure ?? access) : undefined;
  const limits = access && role === 'member' && (access.stage || access.onlyAssigned || access.material === false || !!access.intakeOwner || !!access.tools);
  return {
    ...(role === 'guest' && access && span
      ? {
          guest: {
            access: access.guest ?? 'view',
            wholeProject: span.general,
            tasksOnly: !!access.tasks && !span.general && !span.areas.size,
            onlyAssigned: !!access.onlyAssigned,
            ownCreated: !!access.ownCreated,
            material: access.material !== false,
            until: access.until ?? null,
            // ADR 0235: released tools (missing = all)
            ...(access.tools ? { tools: [...access.tools] as GuestChoice[] } : {}),
          },
        }
      : {}),
    ...(limits ? { limits: { access: access.stage ?? 'edit', onlyAssigned: !!access.onlyAssigned, ownCreated: !!access.ownCreated, material: access.material !== false, intake: access.intakeOwner ? ('assigned' as const) : ('all' as const), ...(access.tools ? { tools: [...access.tools] } : {}) } } : {}),
    ...(access?.preview ? { preview: true } : {}),
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    key: row.key,
    color: row.color,
    archived: !!row.archivedAt,
    version: row.version,
    role,
    createdAt: row.createdAt.toISOString(),
    ...visibleTools(projectSettings(row), toolViewer(role, access)),
    // Project status with note is project level: guests with area sharing do not see it (P15)
    ...(role === 'guest' && span && !span.general ? { health: null } : {}),
    // W10: Reason for the block is internal administration
    ...(role === 'guest' ? { externalLock: null } : {}),
  };
}

/** W1 (ADR 0070): Show tools only when the person sees them according to registration – not an empty rider */
export function toolViewer(role: string, access: Access | null | undefined): ToolViewer {
  return { lead: role === 'lead', guest: role === 'guest', stage: stageOf(access), material: !access || access.material !== false, tools: access?.tools ? [...access.tools] : null };
}
function visibleTools<T extends { tools: ProjectTool[]; order: ProjectHome[]; home: ProjectHome }>(s: T, v: ToolViewer): T {
  const tools = s.tools.filter((x) => toolVisible(x, v));
  if (tools.length === s.tools.length) return s;
  const seen = new Set<string>(['tasks', ...tools]);
  return { ...s, tools, order: s.order.filter((x) => seen.has(x)), home: seen.has(s.home) ? s.home : 'tasks' };
}

/**
 * W07: Order of the toolbar – saved order reduced to the tools connected; missing (reconnected, in the future
 * added) attached at the back, the tasks at the front. Without stored order, the previously visible one
 * applies: start page first, then tasks, then tools in the switched-on order (stock projects).
 */
export function toolOrder(stored: string[] | undefined, tools: ProjectTool[], home: ProjectHome): ProjectHome[] {
  const visible: ProjectHome[] = ['tasks', ...tools];
  const base = stored ?? [home, ...visible.filter((x) => x !== home)];
  const kept = [...new Set(base)].filter((x): x is ProjectHome => (visible as string[]).includes(x));
  const missing = visible.filter((x) => !kept.includes(x));
  return kept.includes('tasks') ? [...kept, ...missing] : ['tasks' as const, ...kept, ...missing.filter((x) => x !== 'tasks')];
}

/** Tools, homepage and status from the project settings (P9) – the same for all members */
export function projectSettings(row: typeof project.$inferSelect) {
  const s = row.settings ?? {};
  const tools = (s.tools ?? []).filter((x): x is ProjectTool => (PROJECT_TOOLS as readonly string[]).includes(x));
  // Start page only as long as the tool is switched on (hiding falls back to the tasks)
  const home = s.home && s.home !== 'tasks' && (tools as string[]).includes(s.home) ? (s.home as ProjectTool) : ('tasks' as const);
  return {
    tools,
    home,
    order: toolOrder(s.order, tools, home),
    generalAreaPosition: s.generalAreaPosition ?? null,
    generalAreaHidden: s.generalAreaHidden ?? false,
    display: (s.display ?? DEFAULT_DISPLAY) as ProjectDisplayDto,
    externalLock: s.externalLock ?? null,
    purpose: s.purpose ?? null,
    dataNotice: s.dataNotice ?? null,
    site: s.site ?? null,
    overviewBlocks: s.overviewBlocks ?? null,
    overviewWidgets: s.overviewWidgets ?? null,
    overviewCards: (s.overviewCards ?? null) as OverviewCard[] | null,
    health: s.health ? healthDto(row.id, s.health) : null,
    template: s.template === true,
    templateRelease: s.templateRelease ? { version: s.templateRelease.version, publishedAt: s.templateRelease.publishedAt } : null,
    sharing: s.sharing ?? ('members' as const),
    commentTaskReply: s.commentTaskReply ?? null,
    phase: s.phase ?? ('active' as const),
    startDate: s.startDate ?? null,
    endDate: s.endDate ?? null,
    firstStep: s.firstStep ?? null,
    series: s.series ?? null,
    planned: !!(s.blueprint || s.anchors?.length || s.roles?.length || s.planSteps?.length || s.planModules?.length),
    approvalPreset: s.approvalPreset?.length ? s.approvalPreset.map((x) => ({ name: x.name, mode: x.mode, approverIds: x.roles.map((k) => s.roles?.find((r) => r.key === k)?.userId).filter((u): u is string => !!u) })) : null,
  };
}

export async function getProject(q: Q, projectId: string, forUpdate = false) {
  const query = q.select().from(project).where(eq(project.id, projectId));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

export async function membership(q: Q, projectId: string, userId: string) {
  const [row] = await q.select().from(projectMember).where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  return row ?? null;
}

/** Project cards of the lobby: only projects in which the person is a member (island principle, admin view) */
export async function projectCards(q: Q, workspaceId: string, userId: string, archived: boolean): Promise<ProjectCardDto[]> {
  const today = todayIn(config.timeZone);
  // One aggregate per member project, including projects with no active tasks.
  const counts = q
    .select({
      open: dsql<number>`count(*) filter (where ${task.completedAt} is null)::int`.as('open_count'),
      done: dsql<number>`count(*) filter (where ${task.completedAt} is not null)::int`.as('done_count'),
      overdue: dsql<number>`count(*) filter (where ${task.completedAt} is null and ${task.dueDate} < ${today}::date)::int`.as('overdue_count'),
    })
    .from(task)
    .where(and(eq(task.projectId, project.id), isNull(task.archivedAt)))
    .as('counts');
  const rows = await q
    .select({
      p: project,
      role: projectMember.role,
      open: counts.open,
      done: counts.done,
      overdue: counts.overdue,
      next: dsql<{ id: string; title: string; dueDate: string } | null>`(select json_build_object('id', t.id, 'title', t.title, 'dueDate', to_char(t.due_date, 'YYYY-MM-DD')) from ${task} t
        where t.project_id = ${project.id} and t.milestone and t.completed_at is null and t.archived_at is null and t.due_date is not null order by t.due_date, t.id limit 1)`,
    })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .innerJoinLateral(counts, dsql`true`)
    .where(
      and(
        eq(projectMember.userId, userId),
        eq(project.workspaceId, workspaceId),
        archived ? dsql`${project.archivedAt} is not null` : isNull(project.archivedAt),
        // ADR 0125: Trash neither under the current nor in the archive
        isNull(project.trashedAt),
      ),
    )
    .orderBy(desc(project.lastActivityAt), asc(project.name));
  // Access area (P15): counters only for visible tasks
  const restricted = await restrictedProjects(q, userId);
  for (const r of rows) {
    const access = restricted.get(r.p.id);
    if (!access) continue;
    const [c] = await q
      .select({
        open: dsql<number>`count(*) filter (where ${task.completedAt} is null)::int`,
        done: dsql<number>`count(*) filter (where ${task.completedAt} is not null)::int`,
        overdue: dsql<number>`count(*) filter (where ${task.completedAt} is null and ${task.dueDate} < ${today}::date)::int`,
      })
      .from(task)
      .where(and(eq(task.projectId, r.p.id), isNull(task.archivedAt), taskCondition(access)));
    r.open = c?.open ?? 0;
    r.done = c?.done ?? 0;
    r.overdue = c?.overdue ?? 0;
    const [m] = await q
      .select({ id: task.id, title: task.title, dueDate: task.dueDate })
      .from(task)
      .where(and(eq(task.projectId, r.p.id), eq(task.milestone, true), isNull(task.completedAt), isNull(task.archivedAt), isNotNull(task.dueDate), taskCondition(access)))
      .orderBy(asc(task.dueDate), asc(task.id))
      .limit(1);
    r.next = m ? { id: m.id, title: m.title, dueDate: m.dueDate! } : null;
  }
  // P24: Project management per project (one call for all cards)
  const leads = rows.length
    ? await q
        .select({ projectId: projectMember.projectId, userId: projectMember.userId, name: user.name })
        .from(projectMember)
        .innerJoin(user, eq(user.id, projectMember.userId))
        .where(and(inArray(projectMember.projectId, rows.map((r) => r.p.id)), eq(projectMember.role, 'lead')))
        .orderBy(asc(user.name))
    : [];
  const colors = await projectColors(q, workspaceId, rows.map(r => r.p));
  const covers = await projectCovers(q, workspaceId, rows.map((r) => r.p.id));
  // ADR 0122: Favorites of the person and own teams working in the project (member of the project or explicitly assigned)
  const ids = rows.map((r) => r.p.id);
  const favs = new Set(ids.length ? (await q.select({ id: projectFavorite.projectId }).from(projectFavorite).where(and(eq(projectFavorite.userId, userId), inArray(projectFavorite.projectId, ids)))).map((x) => x.id) : []);
  const places = await placesOf(q, userId, ids);
  const myTeams = (await q.select({ id: team.id, name: team.name, memberIds: team.memberIds, projectIds: team.projectIds }).from(team).where(and(eq(team.workspaceId, workspaceId), eq(team.archived, false)))).filter((t) => t.memberIds.includes(userId));
  const memberRows = ids.length && myTeams.length ? await q.select({ projectId: projectMember.projectId, userId: projectMember.userId }).from(projectMember).where(inArray(projectMember.projectId, ids)) : [];
  const teamsOf = (pid: string) => {
    const people = new Set(memberRows.filter((m) => m.projectId === pid).map((m) => m.userId));
    return myTeams.filter((t) => t.projectIds.includes(pid) || t.memberIds.some((u) => u !== userId && people.has(u))).map((t) => ({ id: t.id, name: t.name }));
  };
  const cards: ProjectCardDto[] = rows.map((r) => ({
    ...toProjectDto(r.p, r.role, restricted.get(r.p.id)),
    color: colors.get(r.p.id) ?? null,
    coverUrl: covers.get(r.p.id)?.url ?? null,
    coverFocus: covers.get(r.p.id)?.focus ?? 50,
    openTasks: Number(r.open),
    doneTasks: Number(r.done),
    lastActivityAt: r.p.lastActivityAt.toISOString(),
    overdueTasks: Number(r.overdue),
    nextMilestone: r.next,
    leads: leads.filter((l) => l.projectId === r.p.id).map((l) => ({ userId: l.userId, name: l.name })),
    favorite: favs.has(r.p.id),
    folderId: places.get(r.p.id) ?? null,
    teams: teamsOf(r.p.id),
  }));
  if (!archived) await addAttentionSignals(q, cards, restricted);
  return cards;
}

// Batch by tool, then apply the same area boundaries as the individual views
// before adding up balances. Never expose hidden rows, totals or identifiers.
async function addAttentionSignals(q: Q, cards: ProjectCardDto[], restricted: Map<string, Access>) {
  const active = cards.filter(c => !c.template && c.phase !== 'done');
  const budgets = active.filter(c => c.tools.includes('budget') && seesData(restricted.get(c.id), 'budget'));
  const risks = active.filter(c => c.tools.includes('goals') && c.role !== 'guest');
  if (budgets.length) {
    const { budgetLine: line, budgetExpense, budgetCommitment } = schema;
    // Subtract all expenses and only the unbilled remainder of each active commitment.
    const rows = await q.select({
      projectId: line.projectId, areaId: line.areaId,
      balance: dsql<string>`${line.planCents}
        - coalesce((select sum(e.amount_cents) from ${budgetExpense} e where e.line_id = ${line}.id), 0)
        - coalesce((select sum(greatest(0, c.amount_cents - coalesce((
            select sum(e.amount_cents) from ${budgetExpense} e
            where e.line_id = c.line_id and e.commitment_id = c.id), 0)))
          from ${budgetCommitment} c where c.line_id = ${line}.id and not c.cancelled), 0)`,
    }).from(line).where(inArray(line.projectId, budgets.map(c => c.id)));
    const totals = new Map<string, bigint>();
    for (const row of rows) {
      if (!ctxSees({ access: restricted.get(row.projectId) }, row.areaId)) continue;
      totals.set(row.projectId, (totals.get(row.projectId) ?? 0n) + BigInt(row.balance));
    }
    for (const c of budgets) if ((totals.get(c.id) ?? 0n) < 0n) c.budgetDeficit = true;
  }
  if (risks.length) {
    const risk = schema.projectRisk;
    const rows = await q.selectDistinct({ projectId: risk.projectId, areaId: risk.areaId }).from(risk)
      .where(and(inArray(risk.projectId, risks.map(c => c.id)), dsql`${risk.state} <> 'closed'`,
        dsql`${risk.probability} * ${risk.severity} >= ${HIGH_RISK_SCORE}`));
    const visible = new Set(rows.filter(r => ctxSees({ access: restricted.get(r.projectId) }, r.areaId)).map(r => r.projectId));
    for (const c of risks) if (visible.has(c.id)) c.highRisk = true;
  }
}

export function hasMemberRestrictions(m: typeof projectMember.$inferSelect) {
  return !!m.guestAccess || m.guestOnlyAssigned || !m.scopeMaterial || m.scopeIntake === 'assigned' || !!normalizeMemberTools(m.guestTools);
}

export function delegatedTools(m: typeof projectMember.$inferSelect | null) {
  return !!m && m.role === 'member' && m.manageTools && !hasMemberRestrictions(m);
}

export async function listMembers(q: Q, projectId: string): Promise<ProjectMemberDto[]> {
  const rows = await q
    .select({ m: projectMember, name: user.name, email: user.email, image: user.image, updatedAt: user.updatedAt })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .where(eq(projectMember.projectId, projectId))
    .orderBy(asc(user.name), asc(user.id));
  // N01: Link guests without (placeholder) address, marked
  return rows.map((r) => {
    if (isLinkGuestEmail(r.email)) return { userId: r.m.userId, name: r.name, email: '', role: r.m.role, version: r.m.version, viaLink: true };
    // ADR 0063: Member's access profile (only if restricted)
    const m = r.m;
    const profiled = m.role === 'member' && hasMemberRestrictions(m);
    return {
      userId: m.userId,
      name: r.name,
      image: memberAvatarUrl(projectId, m.userId, r.image, r.updatedAt),
      email: r.email,
      role: m.role,
      version: m.version,
      ...(delegatedTools(m) ? { manageTools: true } : {}),
      ...(profiled ? { profile: { access: m.guestAccess ?? 'edit', onlyAssigned: m.guestOnlyAssigned, ownCreated: m.scopeCreated, material: m.scopeMaterial, intake: m.scopeIntake === 'assigned' ? ('assigned' as const) : ('all' as const), ...(normalizeMemberTools(m.guestTools) ? { tools: normalizeMemberTools(m.guestTools) } : {}) } } : {}),
    };
  });
}

export async function getMemberDto(q: Q, projectId: string, userId: string): Promise<ProjectMemberDto | null> {
  return (await listMembers(q, projectId)).find((m) => m.userId === userId) ?? null;
}

export async function memberImage(q: Q, workspaceId: string, projectId: string, userId: string) {
  const [row] = await q.select({ image: user.image }).from(projectMember).innerJoin(user, eq(user.id, projectMember.userId))
    .where(and(eq(projectMember.workspaceId, workspaceId), eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)));
  return row?.image ?? null;
}

export async function touchActivity(q: Q, projectId: string): Promise<void> {
  await q.update(project).set({ lastActivityAt: new Date() }).where(eq(project.id, projectId));
}

/** P21: former members and guests – only name and whether guest (who is there again is not here) */
export async function formerMembers(q: Q, projectId: string): Promise<FormerMemberDto[]> {
  const f = schema.formerMember;
  return q
    .select({ userId: f.userId, name: f.name, guest: f.guest })
    .from(f).innerJoin(user, eq(user.id, f.userId))
    .where(and(eq(f.projectId, projectId), dsql`not exists (select 1 from ${projectMember} m where m.project_id = ${f.projectId} and m.user_id = ${f.userId})`))
    .orderBy(asc(f.name));
}

/**
 * P24: Lobby timeline. For each project (member, not archived, not template) Span of start and deadline days
 * and milestones – only what the person sees (access area, task view).
 */
export async function portfolio(q: Q, workspaceId: string, userId: string): Promise<PortfolioDto> {
  const projects = await q
    .select({ id: project.id, settings: project.settings })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .where(and(eq(projectMember.userId, userId), eq(project.workspaceId, workspaceId), isNull(project.archivedAt)));
  const ids = projects.filter((p) => p.settings?.template !== true).map((p) => p.id);
  const restricted = await restrictedProjects(q, userId);
  const spanCols = {
    projectId: task.projectId,
    first: dsql<string | null>`to_char(least(min(${task.startDate}), min(${task.dueDate})), 'YYYY-MM-DD')`,
    last: dsql<string | null>`to_char(greatest(max(${task.startDate}), max(${task.dueDate})), 'YYYY-MM-DD')`,
  };
  const msCols = { projectId: task.projectId, id: task.id, title: task.title, dueDate: task.dueDate, completedAt: task.completedAt };
  const spans = new Map<string, { first: string | null; last: string | null }>();
  const ms = new Map<string, PortfolioRowDto['milestones']>();
  const addMs = (rows: { projectId: string; id: string; title: string; dueDate: string | null; completedAt: Date | null }[]) => {
    for (const m of rows) {
      const list = ms.get(m.projectId) ?? [];
      if (list.length < 200) list.push({ id: m.id, title: m.title, dueDate: m.dueDate!, done: !!m.completedAt });
      ms.set(m.projectId, list);
    }
  };
  // Full view: all projects in one query each; restricted view per project with filter
  const full = ids.filter((id) => !restricted.has(id));
  if (full.length) {
    for (const r of await q.select(spanCols).from(task).where(and(inArray(task.projectId, full), isNull(task.archivedAt))).groupBy(task.projectId)) spans.set(r.projectId, r);
    addMs(
      await q
        .select(msCols)
        .from(task)
        .where(and(inArray(task.projectId, full), isNull(task.archivedAt), eq(task.milestone, true), isNotNull(task.dueDate)))
        .orderBy(asc(task.dueDate), asc(task.id)),
    );
  }
  for (const id of ids.filter((x) => restricted.has(x))) {
    const visible = and(eq(task.projectId, id), isNull(task.archivedAt), taskCondition(restricted.get(id)!));
    for (const r of await q.select(spanCols).from(task).where(visible).groupBy(task.projectId)) spans.set(r.projectId, r);
    addMs(await q.select(msCols).from(task).where(and(visible, eq(task.milestone, true), isNotNull(task.dueDate))).orderBy(asc(task.dueDate), asc(task.id)).limit(200));
  }
  const items: PortfolioRowDto[] = ids.map((id) => ({ projectId: id, first: spans.get(id)?.first ?? null, last: spans.get(id)?.last ?? null, milestones: ms.get(id) ?? [] }));
  return { today: todayIn(config.timeZone), items };
}

/** P25: occupied abbreviations in the workspace – current and earlier (references should remain clear) */
export async function takenKeys(q: Q, workspaceId: string, except?: string): Promise<Set<string>> {
  const rows = await q.select({ id: project.id, key: project.key, settings: project.settings }).from(project).where(eq(project.workspaceId, workspaceId));
  const out = new Set<string>();
  for (const r of rows) {
    if (r.id === except) continue;
    out.add(r.key);
    for (const k of r.settings?.formerKeys ?? []) out.add(k);
  }
  return out;
}

/** P25: free abbreviation for a new project (bar against simultaneous creation in the workspace) */
export async function newProjectKey(tx: Tx, workspaceId: string, name: string): Promise<string> {
  await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${'project-key:' + workspaceId}))`);
  return uniqueProjectKey(deriveProjectKey(name), await takenKeys(tx, workspaceId));
}

/** 0.322: Project status for the interface – image as URL (library directly, own image versioned via the API) */
export function healthDto(projectId: string, h: NonNullable<ProjectSettings['health']>) {
  const image = h.image ?? null;
  return { kind: h.kind, note: h.note, by: h.by, at: h.at, imageUrl: image ? (image.startsWith('upload:') ? `/api/projects/${projectId}/status-image?v=${image.slice(7)}` : image) : null, imageFocus: h.imageFocus ?? 50, imageFocusX: h.imageFocusX ?? 50 };
}
