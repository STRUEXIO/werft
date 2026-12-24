import { and, eq, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { isGuestOptIn, isScopeTool, MATERIAL_TOOLS, type GuestAccess, type GuestTool, type ScopeTool } from '@werft/domain';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';

/**
 * access area (packet P 15), ADR 0018): what a person sees in a project. One job for all paths - queries, live
 * events, searches, counters, notifications, exports and shared writing. * Rules: - Project management sees
 * everything - except private areas of others (ADR 0210- A private area is visible only to the person to whom
 * it belongs - no management, no admin, no guest. - A "team only" area is visible to his team and the teams of
 * the higher-level areas (which manage it anyway) `area_id` (zero = "general"); project structure (status,
 * labels, members) sees everyone.
 */

type Q = Tx | typeof db;

export interface Access {
  /** sees everything (project management or project without hidden areas) */
  full: boolean;
  /** sees “general” and project-wide content (chat) */
  general: boolean;
  /** visible areas (only relevant for `full = false`) */
  areas: ReadonlySet<string>;
  sees(areaId: string | null | undefined): boolean;
  /** only for guests: Level (viewing / commenting / performing / editing) */
  guest?: GuestAccess;
  /** ADR 0063: Restricted member level (missing = edit) */
  stage?: GuestAccess;
  /**
   * ADR 0063: “Area Material” from – `sees`/`areas` then apply to material (files, notes, conversations, chat:
   * nothing), `structure` for lists, sections, areas and sharing tasks.
   */
  structure?: { general: boolean; areas: ReadonlySet<string>; sees(areaId: string | null | undefined): boolean };
  /**
   * P21: Task-accurate view (guests only). If it is missing, the area applies to tasks. Otherwise, the person
   * will only see tasks from visible areas when `byArea`, and in addition exactly those in `ids` (including
   * subtasks).
   */
  tasks?: TaskScope;
  /** P21/ADR 0063: only own tasks (assigned, released, if applicable self-created) */
  onlyAssigned?: boolean;
  ownCreated?: boolean;
  /** P21: Preview “View as a guest” by the project management – only read */
  preview?: boolean;
  /** ADR 0063: "Material of the area" from (only display; blocked via `sees`) */
  material?: false;
  /** W09: End of guest access (only display for the guest – blocked on access decision) */
  until?: string | null;
  /**
   * ADR 0113: Operations in the input only when assigned to that person (user ID) – in addition to range and
   * level. Applies to list, counter, detail, attachments, links, hints and history; the person does not receive
   * live events of the input (list reloads when opened).
   */
  intakeOwner?: string;
  /**
   * ADR 0235/0236: Guests and members with access profile – shared tools (misses = all). Hidden tools are not
   * accessible via their paths (404, `toolOfPath`/`toolOfKind`); in overarching paths (Search, My Day, Course,
   * Contexts...), `toolAccess` filters out the contents of these tools.
   */
  tools?: ReadonlySet<ScopeTool>;
}

export interface TaskScope {
  byArea: boolean;
  ids: ReadonlySet<string>;
}

/** ADR 0063: Level of a person in the project (guest or restricted member); without limitation "Edit" */
export function stageOf(access: Pick<Access, 'guest' | 'stage'> | undefined | null): GuestAccess {
  return access?.guest ?? access?.stage ?? 'edit';
}

/** ADR 0063: View of structure (lists, sections, areas) – further than the material view when “material off” */
export function seesStructure(access: Access | undefined, areaId: string | null | undefined): boolean {
  if (!access) return true;
  return access.structure ? access.structure.sees(areaId) : access.sees(areaId);
}

/** Access profile (guest or member) from the project membership */
interface Profile {
  only: boolean;
  created: boolean;
  material: boolean;
}

export const FULL_ACCESS: Access = Object.freeze({ full: true, general: true, areas: new Set<string>(), sees: () => true });

/* ---------- ADR 0235: Tools for guests and project links ---------- */

/** Saved tool selection as set; zero/missing = all */
function toolSet(tools: readonly string[] | null | undefined): ReadonlySet<ScopeTool> | undefined {
  return tools ? new Set(tools.filter(isScopeTool)) : undefined;
}
const hasMaterial = (tools: ReadonlySet<ScopeTool> | undefined) => !tools || MATERIAL_TOOLS.some((x) => tools.has(x));

/**
 * ADR 0237: Data from a data tool (input, budget, assignment planning) – management and members with “Edit”
 * unless selected in the access profile; guests only if explicitly released (then only read – the guest write
 * list knows no ways of these tools).
 */
export function seesData(access: Pick<Access, 'guest' | 'stage' | 'tools'> | undefined | null, tool: 'intake' | 'budget' | 'resources'): boolean {
  if (access?.guest) return !!access.tools?.has(tool);
  return seesTool(access, tool) && stageOf(access) === 'edit';
}

/** Does the person see this tool? (tools outside the selection – tasks... – regulate other exams) */
export function seesTool(access: Pick<Access, 'tools' | 'guest'> | undefined | null, tool: string): boolean {
  // ADR 0237: Data tools only see guests when expressly released
  if (access?.guest && isGuestOptIn(tool)) return !!access.tools?.has(tool as ScopeTool);
  return !access?.tools || !isScopeTool(tool) || access.tools.has(tool);
}

/** Access for contents of a tool: if it is hidden, the person does not see anything in it (same form as range filter) */
export function toolAccess(access: Access, tool: ScopeTool): Access;
export function toolAccess(access: Access | undefined, tool: ScopeTool): Access | undefined;
export function toolAccess(access: Access | undefined, tool: ScopeTool): Access | undefined {
  if (!access || seesTool(access, tool)) return access;
  return { full: false, general: false, areas: new Set(), sees: () => false, tasks: { byArea: false, ids: new Set() }, ...(access.guest ? { guest: access.guest } : {}), ...(access.stage ? { stage: access.stage } : {}), ...(access.preview ? { preview: true } : {}), tools: access.tools };
}

/** Like `toolAccess`, for access to several projects (Search, My day, hints) */
export function toolMap(restricted: Map<string, Access>, tool: ScopeTool): Map<string, Access> {
  if (![...restricted.values()].some((a) => !seesTool(a, tool))) return restricted;
  return new Map([...restricted].map(([id, a]) => [id, toolAccess(a, tool)]));
}

/** Tool of a content (for content belonging to a selectable tool) */
const KIND_TOOL: Partial<Record<EntityKind, ScopeTool>> = { page: 'docs', pageComment: 'docs', docAsset: 'docs', file: 'files', folder: 'files', inspection: 'files', runsheet: 'events', plan: 'plans', topic: 'talk', post: 'talk', message: 'talk', journal: 'journal', event: 'events', goal: 'goals', risk: 'goals' };
export function toolOfKind(kind: EntityKind | string): ScopeTool | undefined {
  return KIND_TOOL[kind as EntityKind];
}

/**
 * The paths of tasks that only list the contents of a tool (`/tasks/:id/files`...) are not here – they filter
 * with `toolAccess`.
 */
const P = '/api/projects/[0-9a-f-]{36}/';
const TOOL_PATHS: [ScopeTool, RegExp][] = [
  ['docs', new RegExp(`^(${P}(docs-home|pages)(/|$)|/api/(pages|page-comments|doc-assets)/)`)],
  ['files', new RegExp(`^(${P}(files|folders|file-tags|file-views|inspections)(/|$)|/api/(files|folders|inspections)/)`)],
  ['talk', new RegExp(`^(${P}(chat|talk|talk-attachments|topics)(/|$)|/api/(talk-attachments|talk-messages|talk-posts|topics)/)`)],
  ['journal', new RegExp(`^(${P}journal(/|$)|/api/journal/)`)],
  ['events', new RegExp(`^(${P}(events|runsheets)(/|$)|/api/(events|runsheets)/)`)],
  ['approvals', new RegExp(`^${P}(register|decisions)(/|$)`)],
  ['polls', new RegExp(`^${P}polls(/|$)`)],
  ['plans', new RegExp(`^${P}plans(/|$)`)],
  ['overview', new RegExp(`^${P}(overview|statistics)(/|$)`)],
  // ADR 0236: Selectable only for members (guests never see both anyway)
  ['goals', new RegExp(`^${P}(goals|risks)(/|$)`)],
  // ADR 0237: Data tools (Guests also expressly only – check the modules with `seesData`/`seesPeople`)
  ['intake', new RegExp(`^(${P}(intake|forms)(/|$)|/api/(intake|intake-attachments|forms)/)`)],
  ['budget', new RegExp(`^${P}budget(/|$)`)],
  ['people', new RegExp(`^${P}(people|registrations|task-contacts)(/|$)`)],
  ['resources', new RegExp(`^${P}(resources|bookings|shifts|materials)(/|$)`)],
  ['time', new RegExp(`^${P}(time|time-costs|time-rates|time-reports|time-submit|timer)(/|$)`)],
];
/** Exceptions: Filter images and attachments for tasks (choose title image) even with `toolAccess` */
const SOFT_PATHS = new RegExp(`^${P}files/images$`);
export function toolOfPath(path: string): ScopeTool | undefined {
  if (SOFT_PATHS.test(path)) return undefined;
  return TOOL_PATHS.find(([, re]) => re.test(path))?.[0];
}

/** Events of a tool (history, live) */
const TOOL_EVENTS: Partial<Record<ScopeTool, string[]>> = { docs: ['page.'], files: ['file.', 'folder.', 'tags.'], talk: ['talk.'], journal: ['journal.'], events: ['event.'], polls: ['poll.'], plans: ['floorplan.'], goals: ['goal.', 'risk.'], time: ['time.'], people: ['people.'] };
/** ADR 0064/0082/0083/0237: Events of the data tools – only who sees their data */
const DATA_EVENTS: [tool: 'intake' | 'budget' | 'resources', prefixes: string[]][] = [
  ['intake', ['intake.', 'automation.']],
  ['budget', ['budget.']],
  ['resources', ['resource.', 'shift.', 'material.']],
];
const hiddenData = (access: Access) => DATA_EVENTS.filter(([tool]) => !seesData(access, tool)).flatMap(([, p]) => p);
function hiddenEventPrefixes(access: Access | undefined): string[] {
  if (!access?.tools) return [];
  return (Object.entries(TOOL_EVENTS) as [ScopeTool, string[]][]).filter(([tool]) => !access.tools!.has(tool)).flatMap(([, p]) => p);
}

function limited(general: boolean, areas: Set<string>, guest?: GuestAccess): Access {
  return { full: false, general, areas, sees: (id) => (id ? areas.has(id) : general), ...(guest ? { guest } : {}) };
}

interface AreaRow {
  id: string;
  parentId: string | null;
  visibility: string;
  /** ADR 0210: if the information is missing, a private area is considered to be foreign (hidden) */
  ownerId?: string | null;
}

/** ADR 0210: private area not owned by this person (without person: any private) */
const foreignPrivate = (r: AreaRow, userId?: string) => r.visibility === 'private' && (!userId || !r.ownerId || r.ownerId !== userId);

/** Chain from top level to top level (inclusive) */
function chainOf(byId: Map<string, AreaRow>, id: string): string[] {
  const out: string[] = [];
  let cur = byId.get(id);
  while (cur && out.length < 10) {
    out.push(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/**
 * Pure calculation (testable): which areas does a member see with these teams? Private areas (ADR 0210) only
 * with suitable `userId`; without `userId` (guests, public exams) each private area is hidden.
 */
export function visibleAreas(rows: AreaRow[], teams: ReadonlySet<string>, userId?: string): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Set<string>();
  for (const r of rows) {
    const chain = chainOf(byId, r.id);
    const ok = chain.every((y, i) => {
      const a = byId.get(y)!;
      if (a.visibility === 'private') return !foreignPrivate(a, userId);
      return a.visibility !== 'team' || chain.slice(i).some((z) => teams.has(z));
    });
    if (ok) out.add(r.id);
  }
  return out;
}

const areaRows = (q: Q, projectId: string): Promise<AreaRow[]> =>
  q.select({ id: schema.area.id, parentId: schema.area.parentId, visibility: schema.area.visibility, ownerId: schema.area.ownerId }).from(schema.area).where(eq(schema.area.projectId, projectId));

/**
 * ADR 0214: View of a journal link without an account – only areas that are neither “only for the team” nor
 * private (including all ancestors). `root` = area of the link with sub-areas; without `root` the whole project
 * together with “general”.
 */
export async function publicAccess(q: Q, projectId: string, root: string | null): Promise<Access> {
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (!root) return limited(true, open);
  const inside = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (r.parentId && inside.has(r.parentId) && !inside.has(r.id)) (inside.add(r.id), (grew = true));
  }
  return limited(false, new Set([...inside].filter((id) => open.has(id))));
}

/** ADR 0214: Seeds `access` All that `pub` (Whoever shares must not release more than he himself sees.) */
export function covers(access: Access | undefined, pub: Access): boolean {
  if (!access || access.full) return true;
  if (pub.general && !access.sees(null)) return false;
  return [...pub.areas].every((id) => access.sees(id));
}

/** ADR 0210: Project management – everything except private areas */
async function leadAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  const rows = await areaRows(q, projectId);
  if (!rows.some((r) => foreignPrivate(r, userId))) return FULL_ACCESS;
  const all = new Set(rows.map((r) => r.id));
  return limited(true, visibleAreas(rows, all, userId));
}

/** Access of a person in the project; `role` from the project membership */
export async function accessFor(q: Q, projectId: string, userId: string, role: string): Promise<Access> {
  if (role === 'lead') return leadAccess(q, projectId, userId);
  if (role === 'guest') return guestAccessFor(q, projectId, userId);
  const base = await memberAreaAccess(q, projectId, userId);
  // ADR 0063: Member’s access profile (level, only their own tasks, material)
  const [pm] = await q
    .select({ stage: schema.projectMember.guestAccess, only: schema.projectMember.guestOnlyAssigned, created: schema.projectMember.scopeCreated, material: schema.projectMember.scopeMaterial, intake: schema.projectMember.scopeIntake, tools: schema.projectMember.guestTools })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const owner = pm?.intake === 'assigned' ? { intakeOwner: userId } : {};
  // ADR 0236: Tool selection in the access profile – without material tool additionally “material from”
  const tools = toolSet(pm?.tools);
  const withTools = tools ? { tools } : {};
  const material = !!pm && pm.material && hasMaterial(tools);
  if (!pm || (!pm.stage && !pm.only && material)) return { ...base, ...(pm?.intake === 'assigned' ? owner : {}), ...withTools };
  const scoped = await withTaskScope(q, projectId, userId, base, { only: pm.only, created: pm.created, material }, false);
  return pm.stage && pm.stage !== 'edit' ? { ...scoped, stage: pm.stage, ...owner, ...withTools } : { ...scoped, ...owner, ...withTools };
}

async function memberAreaAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  // faster way: without areas “only for the team” and other users’ private areas, there is nothing to hide
  const [team] = await q
    .select({ id: schema.area.id })
    .from(schema.area)
    .where(
      and(
        eq(schema.area.projectId, projectId),
        or(eq(schema.area.visibility, 'team'), and(eq(schema.area.visibility, 'private'), sql`${schema.area.ownerId} is distinct from ${userId}`)),
      ),
    )
    .limit(1);
  if (!team) return FULL_ACCESS;
  const rows = await areaRows(q, projectId);
  const teams = new Set(
    (
      await q
        .select({ areaId: schema.areaMember.areaId })
        .from(schema.areaMember)
        .where(and(eq(schema.areaMember.projectId, projectId), eq(schema.areaMember.userId, userId)))
    ).map((r) => r.areaId),
  );
  return limited(true, visibleAreas(rows, teams, userId));
}

/**
 * Guests: released is the entire project or individual areas including sub-areas. Areas "only for the team"
 * remain hidden within the release (guests are not in any team).
 */
async function guestAccessFor(q: Q, projectId: string, userId: string): Promise<Access> {
  const base = await guestAreaAccess(q, projectId, userId);
  const [pm] = await q
    .select({ until: schema.projectMember.guestUntil, only: schema.projectMember.guestOnlyAssigned, created: schema.projectMember.scopeCreated, material: schema.projectMember.scopeMaterial, tools: schema.projectMember.guestTools })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const tools = toolSet(pm?.tools);
  const profile = { only: pm?.only === true, created: pm?.created === true, material: pm?.material !== false && hasMaterial(tools) };
  return { ...(await withTaskScope(q, projectId, userId, base, profile, true)), until: pm?.until ?? null, ...(tools ? { tools } : {}) };
}

/**
 * P21/ADR 0063: Task Shares, “Own Tasks Only” and “Room Material.” Shared tasks are across areas (never from
 * “Team Only” areas unless the member sees them through their team); “Own Only” restricts the area view to
 * assigned (and optionally self-created) tasks `structure` visible.
 */
async function withTaskScope(q: Q, projectId: string, userId: string, base: Access, profile: Profile, guest: boolean): Promise<Access> {
  const granted = (
    await q
      .select({ id: schema.taskGrant.taskId })
      .from(schema.taskGrant)
      .where(and(eq(schema.taskGrant.projectId, projectId), eq(schema.taskGrant.userId, userId)))
  ).map((r) => r.id);
  const only = profile.only;
  if (!only && !granted.length && profile.material) return base;
  const rows = await areaRows(q, projectId);
  // What the person sees in areas at all (guests: never "only for the team"; members: about their teams)
  const open = guest ? visibleAreas(rows, new Set()) : base.full ? new Set(rows.map((r) => r.id)) : new Set(base.areas);
  const ids = new Set<string>();
  if (granted.length) {
    for (const t of await q.select({ id: schema.task.id, areaId: schema.task.areaId }).from(schema.task).where(inArray(schema.task.id, granted))) {
      if (!t.areaId || open.has(t.areaId)) ids.add(t.id);
    }
  }
  if (only) {
    const mine = sql`exists (select 1 from ${schema.taskAssignee} a where a.task_id = ${schema.task.id} and a.user_id = ${userId})`;
    const own = await q
      .select({ id: schema.task.id, areaId: schema.task.areaId })
      .from(schema.task)
      .where(and(eq(schema.task.projectId, projectId), profile.created ? or(eq(schema.task.createdBy, userId), mine) : mine));
    for (const t of own) if (base.sees(t.areaId)) ids.add(t.id);
  }
  // Sub-tasks are part of their task
  if (ids.size) {
    for (const t of await q.select({ id: schema.task.id }).from(schema.task).where(and(eq(schema.task.projectId, projectId), inArray(schema.task.parentId, [...ids])))) ids.add(t.id);
  }
  const areas = base.full ? open : base.areas;
  const sees = base.full ? (id: string | null | undefined) => (id ? open.has(id) : true) : base.sees;
  const scope = { tasks: { byArea: !only, ids }, onlyAssigned: only, ...(only ? { ownCreated: profile.created } : {}) };
  if (profile.material) return { full: false, general: base.general, areas, sees, guest: base.guest, ...scope };
  // Material from: Material view empty, structure and tasks via `structure`
  return { full: false, general: false, areas: new Set(), sees: () => false, guest: base.guest, structure: { general: base.general, areas, sees }, ...scope, material: false } as Access;
}

async function guestAreaAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  const [pm] = await q
    .select({ access: schema.projectMember.guestAccess, whole: schema.projectMember.guestWhole })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const level = pm?.access ?? 'view';
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (pm?.whole) {
    if (open.size === rows.length) return { ...FULL_ACCESS, guest: level };
    return limited(true, open, level);
  }
  const granted = new Set(
    (
      await q
        .select({ areaId: schema.projectGrant.areaId })
        .from(schema.projectGrant)
        .where(and(eq(schema.projectGrant.projectId, projectId), eq(schema.projectGrant.userId, userId)))
    ).map((r) => r.areaId),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const areas = new Set<string>();
  for (const r of rows) if (open.has(r.id) && chainOf(byId, r.id).some((a) => granted.has(a))) areas.add(r.id);
  return limited(false, areas, level);
}

/**
 * W09: Preview “This is how this person sees the project” BEFORE the invitation – the same invoice as for a
 * real guest (areas “only for the team” remain hidden), only with the planned scope instead of saved releases.
 */
export async function hypotheticalGuestAccess(q: Q, projectId: string, s: { access: GuestAccess; whole: boolean; areaIds: string[]; tools?: readonly string[] | null }): Promise<Access> {
  const base = await hypotheticalAreas(q, projectId, s);
  const tools = toolSet(s.tools);
  if (!tools) return base;
  // ADR 0235: without material tools such as “material from” – structure and tasks remain over `structure`
  if (!hasMaterial(tools)) return { full: false, general: false, areas: new Set(), sees: () => false, guest: base.guest, structure: { general: base.general, areas: base.full ? new Set() : base.areas, sees: base.sees }, tasks: { byArea: true, ids: new Set() }, material: false, tools } as Access;
  return { ...base, tools };
}

async function hypotheticalAreas(q: Q, projectId: string, s: { access: GuestAccess; whole: boolean; areaIds: string[] }): Promise<Access> {
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (s.whole) {
    if (open.size === rows.length) return { ...FULL_ACCESS, guest: s.access };
    return limited(true, open, s.access);
  }
  const granted = new Set(s.areaIds);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const areas = new Set<string>();
  for (const r of rows) if (open.has(r.id) && chainOf(byId, r.id).some((a) => granted.has(a))) areas.add(r.id);
  return limited(false, areas, s.access);
}

/**
 * Limited projects of a person (Search, My Day, Entrance): only projects in which he does not see everything.
 */
export async function restrictedProjects(q: Q, userId: string): Promise<Map<string, Access>> {
  const rows = await q
    .selectDistinct({ projectId: schema.projectMember.projectId, role: schema.projectMember.role })
    .from(schema.projectMember)
    .leftJoin(
      schema.area,
      and(
        eq(schema.area.projectId, schema.projectMember.projectId),
        // ADR 0210: Other users’ private areas also restrict project management
        or(eq(schema.area.visibility, 'team'), and(eq(schema.area.visibility, 'private'), sql`${schema.area.ownerId} is distinct from ${userId}`)),
      ),
    )
    .where(
      and(
        eq(schema.projectMember.userId, userId),
        or(
          isNotNull(schema.area.id),
          eq(schema.projectMember.role, 'guest'),
          // ADR 0063: Members with access profile
          isNotNull(schema.projectMember.guestAccess),
          eq(schema.projectMember.guestOnlyAssigned, true),
          eq(schema.projectMember.scopeMaterial, false),
          isNotNull(schema.projectMember.scopeIntake),
          // ADR 0236: Tool selection
          isNotNull(schema.projectMember.guestTools),
          sql`exists (select 1 from ${schema.taskGrant} g where g.project_id = ${schema.projectMember.projectId} and g.user_id = ${userId})`,
        ),
      ),
    );
  const out = new Map<string, Access>();
  for (const r of rows) {
    const a = await accessFor(q, r.projectId, userId, r.role);
    if (!a.full || a.stage || a.intakeOwner || a.tools) out.set(r.projectId, a);
  }
  return out;
}

/** SQL Condition “Area Visible” for a `area_id`-Column; undefined = no restriction */
export function areaCondition(access: Access, column: AnyPgColumn | SQL): SQL | undefined {
  if (access.full) return undefined;
  const ids = [...access.areas];
  const col = column as AnyPgColumn;
  const parts = [access.general ? isNull(col) : undefined, ids.length ? inArray(col, ids) : undefined].filter((x): x is SQL => !!x);
  if (!parts.length) return sql`false`;
  return parts.length === 1 ? parts[0] : or(...parts);
}

/** Condition over several projects: unrestricted free, restricted only in visible areas */
export function crossCondition(restricted: Map<string, Access>, projectCol: AnyPgColumn, areaCol: AnyPgColumn | SQL): SQL | undefined {
  if (!restricted.size) return undefined;
  const parts: SQL[] = [notInArray(projectCol, [...restricted.keys()])];
  for (const [id, a] of restricted) parts.push(and(eq(projectCol, id), areaCondition(a, areaCol))!);
  return or(...parts);
}

/**
 * P21: SQL condition “task visible” – without a task view such as `areaCondition`, otherwise area (if
 * applicable) `byArea` or explicitly visible task. columns selectable (task, event, notification).
 */
export function taskCondition(access: Access, idCol: AnyPgColumn = schema.task.id, areaCol: AnyPgColumn | SQL = schema.task.areaId): SQL | undefined {
  if (!access.tasks) return areaCondition(access, areaCol);
  const parts: SQL[] = [];
  if (access.tasks.byArea) {
    const c = areaCondition(access.structure ? { ...access, ...access.structure, full: false } : access, areaCol);
    if (c === undefined) return undefined;
    parts.push(c);
  }
  if (access.tasks.ids.size) parts.push(inArray(idCol, [...access.tasks.ids]));
  if (!parts.length) return sql`false`;
  return parts.length === 1 ? parts[0] : or(...parts);
}

/** Does the person see this task? (JS counterpart to `taskCondition`) */
export function seesTask(access: Access | undefined, t: { id: string; areaId: string | null }): boolean {
  if (!access) return true;
  if (!access.tasks) return access.sees(t.areaId);
  return (access.tasks.byArea && seesStructure(access, t.areaId)) || access.tasks.ids.has(t.id);
}

/** Over several projects (Search, My Day, Entrance) – like `crossCondition`, but tasks-exact */
export function crossTaskCondition(restricted: Map<string, Access>, projectCol: AnyPgColumn, idCol: AnyPgColumn, areaCol: AnyPgColumn | SQL): SQL | undefined {
  if (!restricted.size) return undefined;
  const parts: SQL[] = [notInArray(projectCol, [...restricted.keys()])];
  for (const [id, a] of restricted) parts.push(and(eq(projectCol, id), taskCondition(a, idCol, areaCol) ?? sql`true`)!);
  return or(...parts);
}

/** Events (course, live): structure always, content only from visible areas or visible tasks */
export function eventCondition(access: Access): SQL | undefined {
  // ADR 0064: Tasks in the project input only see management and members with "Edit"
  // ADR 0082: Budget as well (amounts for processors only)
  // ADR 0237: per data tool
  const data = hiddenData(access);
  const intake = data.length ? and(...data.map((x) => sql`${schema.event.type} not like ${x + '%'}`)) : undefined;
  // ADR 0084: Goals & Risks Never for Guests
  const members = access.guest ? sql`${schema.event.type} not like 'goal.%' and ${schema.event.type} not like 'risk.%'` : undefined;
  const base = eventConditionBase(access);
  // ADR 0113: only own processes – external process and rule events not in the course
  const owner = access.intakeOwner
    ? sql`(${schema.event.type} not like 'intake.%' or ${schema.event.entityId} in (select i.id::text from intake_item i where i.assignee_id = ${access.intakeOwner})) and ${schema.event.type} not like 'automation.%'`
    : undefined;
  // ADR 0235: Hidden Tools Events
  const hidden = hiddenEventPrefixes(access);
  const tools = hidden.length ? and(...hidden.map((x) => sql`${schema.event.type} not like ${x + '%'}`)) : undefined;
  const parts = [intake, members, base, owner, tools].filter((x): x is SQL => !!x);
  return parts.length ? and(...parts) : undefined;
}

/** ADR 0113: Condition for operations (range + only assigned if applicable) */
export function intakeCondition(access: Access, areaCol: AnyPgColumn, assigneeCol: AnyPgColumn): SQL | undefined {
  const parts = [areaCondition(access, areaCol), access.intakeOwner ? eq(assigneeCol, access.intakeOwner) : undefined].filter((x): x is SQL => !!x);
  return parts.length ? and(...parts) : undefined;
}

/** JS counterpart: does the person see this process? (stage checks `seesIntake` separately) */
export function seesIntakeItem(access: Access, item: { areaId: string | null; assigneeId: string | null }): boolean {
  return access.sees(item.areaId) && (!access.intakeOwner || item.assigneeId === access.intakeOwner);
}

/** ADR 0064: Project entrance – never for guests, only with “Edit” stage */
export function seesIntake(access: Pick<Access, 'guest' | 'stage'> | undefined): boolean {
  return !access?.guest && stageOf(access) === 'edit';
}

function eventConditionBase(access: Access): SQL | undefined {
  if (access.full) return undefined;
  const cond = areaCondition(access, schema.event.areaId);
  if (!access.tasks) return or(eq(schema.event.scoped, false), cond);
  // ADR 0063: for "material from" structure events (lists, sections, areas) of release remain visible
  const structure = access.structure
    ? and(isNull(schema.event.taskId), sql`split_part(${schema.event.type}, '.', 1) in ('list', 'section', 'area')`, areaCondition({ ...access, ...access.structure, full: false }, schema.event.areaId) ?? sql`true`)
    : undefined;
  return or(
    eq(schema.event.scoped, false),
    structure,
    and(isNull(schema.event.taskId), cond ?? sql`true`),
    and(isNotNull(schema.event.taskId), taskCondition(access, schema.event.taskId as AnyPgColumn, schema.event.areaId) ?? sql`true`),
  );
}

const STRUCTURE_EVENT = /^(list|section|area)\./;

/** JS counterpart for live matching */
export function seesEvent(access: Access | undefined, e: { scoped: boolean; areaId: string | null; taskId: string | null; type?: string }): boolean {
  if (access && e.type && hiddenData(access).some((x) => e.type!.startsWith(x))) return false;
  if (access?.guest && (e.type?.startsWith('goal.') || e.type?.startsWith('risk.'))) return false;
  // ADR 0235: hidden tools
  if (access?.tools && e.type && hiddenEventPrefixes(access).some((x) => e.type!.startsWith(x))) return false;
  // ADR 0113: live without process/rule events (assignment is not safely checkable in the event) – list reloads
  if (access?.intakeOwner && (e.type?.startsWith('intake.') || e.type?.startsWith('automation.'))) return false;
  if (!access || !e.scoped) return true;
  if (!e.taskId && access.structure && e.type && STRUCTURE_EVENT.test(e.type)) return access.structure.sees(e.areaId);
  return e.taskId ? seesTask(access, { id: e.taskId, areaId: e.areaId }) : access.sees(e.areaId);
}

/* ---------- Determine area of content ---------- */

export type EntityKind = 'task' | 'list' | 'section' | 'comment' | 'attachment' | 'checklist' | 'file' | 'folder' | 'page' | 'pageComment' | 'docAsset' | 'topic' | 'post' | 'message' | 'area' | 'intake' | 'event' | 'decision' | 'goal' | 'risk' | 'budget' | 'contact' | 'shift' | 'journal' | 'approval' | 'inspection' | 'runsheet' | 'plan';

export interface EntityArea {
  projectId: string;
  areaId: string | null;
  /** P21: related task (task, comment, attachment, checklist point) */
  taskId?: string;
}

/** Project and area of a content – zero if it does not exist */
export async function areaOf(q: Q, kind: EntityKind, id: string): Promise<EntityArea | null> {
  const s = schema;
  const one = async (query: Promise<EntityArea[]>) => (await query)[0] ?? null;
  switch (kind) {
    case 'approval': {
      const [a] = await q.select({ projectId: s.approval.projectId, kind: s.approval.targetKind, id: s.approval.targetId }).from(s.approval).where(eq(s.approval.id, id));
      if (!a) return null;
      const at = await areaOf(q, a.kind, a.id);
      return at?.projectId === a.projectId ? at : null;
    }
    case 'task':
      return one(q.select({ projectId: s.task.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.task).where(eq(s.task.id, id)));
    case 'list':
      return one(q.select({ projectId: s.taskList.projectId, areaId: s.taskList.areaId }).from(s.taskList).where(eq(s.taskList.id, id)));
    case 'section':
      return one(
        q.select({ projectId: s.section.projectId, areaId: s.taskList.areaId }).from(s.section).innerJoin(s.taskList, eq(s.taskList.id, s.section.listId)).where(eq(s.section.id, id)),
      );
    case 'comment':
      return one(q.select({ projectId: s.comment.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.comment).innerJoin(s.task, eq(s.task.id, s.comment.taskId)).where(eq(s.comment.id, id)));
    case 'attachment':
      return one(
        q.select({ projectId: s.attachment.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.attachment).innerJoin(s.task, eq(s.task.id, s.attachment.taskId)).where(eq(s.attachment.id, id)),
      );
    case 'checklist':
      return one(
        q
          .select({ projectId: s.checklistItem.projectId, areaId: s.task.areaId, taskId: s.task.id })
          .from(s.checklistItem)
          .innerJoin(s.task, eq(s.task.id, s.checklistItem.taskId))
          .where(eq(s.checklistItem.id, id)),
      );
    case 'file':
      return one(q.select({ projectId: s.file.projectId, areaId: s.folder.areaId }).from(s.file).leftJoin(s.folder, eq(s.folder.id, s.file.folderId)).where(eq(s.file.id, id)));
    case 'folder':
      return one(q.select({ projectId: s.folder.projectId, areaId: s.folder.areaId }).from(s.folder).where(eq(s.folder.id, id)));
    case 'page':
      return one(q.select({ projectId: s.docPage.projectId, areaId: s.docPage.areaId }).from(s.docPage).where(eq(s.docPage.id, id)));
    case 'pageComment':
      return one(
        q.select({ projectId: s.docComment.projectId, areaId: s.docPage.areaId }).from(s.docComment).innerJoin(s.docPage, eq(s.docPage.id, s.docComment.pageId)).where(eq(s.docComment.id, id)),
      );
    case 'docAsset':
      return one(q.select({ projectId: s.docAsset.projectId, areaId: s.docPage.areaId }).from(s.docAsset).innerJoin(s.docPage, eq(s.docPage.id, s.docAsset.pageId)).where(eq(s.docAsset.id, id)));
    case 'journal':
      return one(q.select({ projectId: s.journalEntry.projectId, areaId: s.journalEntry.areaId }).from(s.journalEntry).where(eq(s.journalEntry.id, id)));
    case 'topic':
      return one(q.select({ projectId: s.talkTopic.projectId, areaId: s.talkTopic.areaId }).from(s.talkTopic).where(eq(s.talkTopic.id, id)));
    case 'post':
      return one(
        q.select({ projectId: s.talkPost.projectId, areaId: s.talkTopic.areaId }).from(s.talkPost).innerJoin(s.talkTopic, eq(s.talkTopic.id, s.talkPost.topicId)).where(eq(s.talkPost.id, id)),
      );
    case 'message':
      // Project chat: project-wide, belongs to “General”
      return one(q.select({ projectId: s.talkMessage.projectId, areaId: sql<null>`null::uuid` }).from(s.talkMessage).where(eq(s.talkMessage.id, id)));
    case 'area':
      return one(q.select({ projectId: s.area.projectId, areaId: s.area.id }).from(s.area).where(eq(s.area.id, id)));
    case 'intake':
      return one(q.select({ projectId: s.intakeItem.projectId, areaId: s.intakeItem.areaId }).from(s.intakeItem).where(eq(s.intakeItem.id, id)));
    case 'event':
      return one(q.select({ projectId: s.projectEvent.projectId, areaId: s.projectEvent.areaId }).from(s.projectEvent).where(eq(s.projectEvent.id, id)));
    case 'inspection':
      return one(q.select({ projectId: s.inspection.projectId, areaId: s.inspection.areaId }).from(s.inspection).where(eq(s.inspection.id, id)));
    case 'runsheet':
      return one(q.select({ projectId: s.runSheet.projectId, areaId: s.runSheet.areaId }).from(s.runSheet).where(eq(s.runSheet.id, id)));
    case 'plan':
      return one(q.select({ projectId: s.projectPlan.projectId, areaId: s.projectPlan.areaId }).from(s.projectPlan).where(eq(s.projectPlan.id, id)));
    case 'decision':
      return one(q.select({ projectId: s.decisionRequest.projectId, areaId: s.decisionRequest.areaId }).from(s.decisionRequest).where(eq(s.decisionRequest.id, id)));
    case 'goal':
      return one(q.select({ projectId: s.projectGoal.projectId, areaId: s.projectGoal.areaId }).from(s.projectGoal).where(eq(s.projectGoal.id, id)));
    case 'risk':
      return one(q.select({ projectId: s.projectRisk.projectId, areaId: s.projectRisk.areaId }).from(s.projectRisk).where(eq(s.projectRisk.id, id)));
    case 'budget':
      return one(q.select({ projectId: s.budgetLine.projectId, areaId: s.budgetLine.areaId }).from(s.budgetLine).where(eq(s.budgetLine.id, id)));
    case 'contact':
      return one(q.select({ projectId: s.projectContact.projectId, areaId: s.projectContact.areaId }).from(s.projectContact).where(eq(s.projectContact.id, id)));
    case 'shift':
      return one(q.select({ projectId: s.projectShift.projectId, areaId: s.projectShift.areaId }).from(s.projectShift).where(eq(s.projectShift.id, id)));
  }
}

/* ---------- Aid for use cases ---------- */

/** ADR 0063: Structure (lists, sections, areas) – like `ctxSees`, but also in the case of “material from” */
export function ctxSeesStructure(ctx: { access?: Access }, areaId: string | null | undefined): boolean {
  return seesStructure(ctx.access, areaId ?? null);
}

/** Does the context see this area? Without access information (internal processes), full view applies. */
export function ctxSees(ctx: { access?: Access }, areaId: string | null | undefined): boolean {
  return !ctx.access || ctx.access.sees(areaId ?? null);
}

/**
 * Visibility has changed (Team only area), Team, assignment of content to another area: Clients reload the
 * project status, connections recalculate their access area.
 */
export async function emitAccessChanged(tx: Tx, ctx: { workspaceId: string; projectId: string; actor: { id: string } }, opId: string | null) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId });
}

/**
 * Content has changed the range: previous history entries (events with `meta`) migrate so that the history does
 * not show anything hidden in the new range. `ids` = affected content (also task IDs for comments and
 * attachments hanging over `meta.taskId` in the course).
 */
/** includeMaterial also retags historical payloads and comment parent references. */
export async function retagEvents(tx: Tx, projectId: string, ids: string[], areaId: string | null, includeMaterial = false) {
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 1000) {
    const part = ids.slice(i, i + 1000);
    await tx
      .update(schema.event)
      .set({ areaId })
      .where(
        and(
          eq(schema.event.scopeType, 'project'),
          eq(schema.event.scopeId, projectId),
          eq(schema.event.scoped, true),
          includeMaterial ? undefined : sql`${schema.event.meta} is not null`,
          or(inArray(schema.event.entityId, part), inArray(sql`${schema.event.meta}->>'taskId'`, part), ...(includeMaterial ? [inArray(sql`${schema.event.payload}->>'pageId'`, part), inArray(sql`${schema.event.payload}->>'fileId'`, part)] : [])),
        ),
      );
  }
}

/** Area resolved: History entries move up one level with the contents */
export async function retagArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(schema.event)
    .set({ areaId: to })
    .where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, projectId), eq(schema.event.scoped, true), eq(schema.event.areaId, from)));
}

/**
 * N01 (0.140): Audience when moving – who sees in the target (area) `toArea`at least one of the contents that
 * he had previously (areas) `fromAreas` in the source project did not see? the same rule as when reading
 * (`accessFor`).
 */
export async function newReaders(q: Q, fromProject: string, fromAreas: (string | null)[], toProject: string, toArea: string | null): Promise<string[]> {
  const members = async (pid: string) => q.select({ u: schema.projectMember.userId, role: schema.projectMember.role }).from(schema.projectMember).where(eq(schema.projectMember.projectId, pid));
  const before = new Map<string, Access>();
  for (const m of await members(fromProject)) before.set(m.u, await accessFor(q, fromProject, m.u, m.role));
  const out: string[] = [];
  for (const m of await members(toProject)) {
    const after = await accessFor(q, toProject, m.u, m.role);
    if (!after.sees(toArea)) continue;
    const was = before.get(m.u);
    if (!was || fromAreas.some((a) => !was.sees(a))) out.push(m.u);
  }
  return out.sort();
}
