import { validDescription, type DescriptionNode } from '@werft/domain';
import type { AreaDto } from './areas.js';
import { z } from 'zod';
import { isProjectPhotoUrl } from './projectPhotos.js';
import { SYMBOL_IDS, type SymbolId } from '@werft/domain';
import { DAY_PATTERN, isPlausibleDay, normalizeColor, type ColorValue, PROJECT_HEALTH, PROJECT_KEY_PATTERN, PROJECT_PHASES, type ProjectPhase, PROJECT_MEMBER_ROLES, PROJECT_ROLES, PROJECT_TOOLS, STATUS_CATEGORIES, TASK_TITLE_MAX, BULK_MAX, REPEAT_UNITS, REPEAT_BASES, type Repeat, SHARING_MODES, type SharingMode, WIP_LIMIT_MAX, type ProjectHealth, type ProjectTool, type GuestAccess, type GuestChoice, type ScopeTool } from '@werft/domain';
import { nameSchema, opIdSchema, patchOf, uuidSchema } from './common.js';
import type { CustomFieldDto, FieldValue } from './fields.js';
import { memberProfileSchema, type FormerMemberDto } from './guests.js';
import { OVERVIEW_CARDS, type OverviewCard } from './signals.js';
import { OVERVIEW_MAX_WIDGETS, overviewWidgetSchema, type OverviewWidget } from './lobby.js';
import { BOARD_MODES, DISPLAY_PROPS, type ProjectDisplayDto } from './display.js';

const statusDisplaySchema = /* @__PURE__ */ (() => z.enum(['none', 'icon', 'title', 'both']))();
const displayPropsSchema = /* @__PURE__ */ (() => z.array(z.enum(DISPLAY_PROPS)).max(DISPLAY_PROPS.length))();
/** ADR 0350: place of a project. `label` names it (Baustelle, Objekt, Location …); an empty address means "still to fill in". */
export const projectSiteSchema = z.object({
  label: z.string().trim().min(1).max(40),
  address: z.string().trim().max(300),
  note: z.string().trim().max(300),
});
export type ProjectSiteDto = z.infer<typeof projectSiteSchema>;

export const listDisplaySchema = /* @__PURE__ */ (() => z.object({ heading: z.enum(['icon','title','both']).optional(), rowColor: z.enum(['none','status','list']).optional(), tint: z.boolean().optional(), status: statusDisplaySchema.optional(), density: z.enum(['compact', 'comfortable']), wrap: z.boolean(), props: displayPropsSchema }))();
export const boardDisplaySchema = /* @__PURE__ */ (() => z.object({ colorMode: z.enum(['column', 'title', 'both', 'icon']).optional(), status: z.enum(['icon', 'title', 'both']).optional(), mode: z.enum(BOARD_MODES), props: displayPropsSchema }))();

/** Possible start pages of a project (Audit F07): tasks or a tool */
export const PROJECT_HOMES = ['tasks', ...PROJECT_TOOLS] as const;
export type ProjectHome = (typeof PROJECT_HOMES)[number];

export const projectRoleSchema = /* @__PURE__ */ (() => z.enum(PROJECT_ROLES))();
export const daySchema = /* @__PURE__ */ (() => z.string().regex(DAY_PATTERN).refine(isPlausibleDay, 'Ungültiges Datum'))();
/** Time HH:MM (24 h) – e.g. due date of a task (ADR 0370) */
export const timeSchema = /* @__PURE__ */ (() => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Ungültige Uhrzeit'))();
export const colorSchema = /* @__PURE__ */ (() => z.string().regex(/^#[0-9a-fA-F]{6}$/))();
/** ADR 0134: professional color value – palette name or own color; HEX is normalized to `#RRGGBB` */
export const colorValueSchema = /* @__PURE__ */ (() => z
  .string()
  .max(16)
  .transform((s, ctx) => {
    const c = normalizeColor(s);
    if (!c) {
      ctx.addIssue({ code: 'custom', message: 'Farbe: Palettenname oder sechsstelliger HEX-Wert (#RRGGBB)' });
      return z.NEVER;
    }
    return c;
  }))();

/* ---------- Projects ---------- */

/** W1 (ADR 0070): Preview when you turn on – who sees the tool (numbers only; names only of those who don’t see it) */
export interface ToolAudienceDto {
  tool: ProjectTool;
  audience: 'all' | 'material' | 'members' | 'editors';
  sensitive: boolean;
  sees: { leads: number; members: number; guests: number; linkGuests: number };
  hidden: { members: number; guests: number; linkGuests: number };
  /** Guests who only see content of their areas or tasks in the tool */
  scoped: number;
  hiddenNames: string[];
}

export interface ProjectDto {
  id: string;
  workspaceId: string;
  name: string;
  /** P25: Abbreviation for task keys (course-42), unique in the workspace */
  key: string;
  color: string | null;
  archived: boolean;
  version: number;
  /** Own role of the requesting person */
  role: z.infer<typeof projectRoleSchema>;
  /** Guests only (P15): own level and whether “general” (whole project) is approved */
  guest?: { access: GuestAccess; wholeProject: boolean; tasksOnly: boolean; onlyAssigned: boolean; ownCreated?: boolean; material?: boolean; until?: string | null; /** ADR 0235: released tools (missing = all) */ tools?: GuestChoice[] };
  /** ADR 0063: restricted member – own level/size (missing = unrestricted) */
  limits?: { access: GuestAccess; onlyAssigned: boolean; ownCreated: boolean; material: boolean; intake?: 'all' | 'assigned'; /** ADR 0236 */ tools?: ScopeTool[] };
  /** P21: Preview “View as a guest” (project management) – only read */
  preview?: boolean;
  createdAt: string;
  /** Tools connected beyond tasks (P9); empty = simple start */
  tools: ProjectTool[];
  /**
   * Home: Tasks (Standard, Rule R3) or a connected tool (Audit F07: a document project starts in the notes)
   */
  home: ProjectHome;
  /** W07: Order of the tool bar (tools connected including tasks); home page is separate from it */
  order: ProjectHome[];
  /** Position of “general” between the main areas; missing/zero = at the end. */
  generalAreaPosition?: string | null;
  /** Hide only the navigation; content without area retains its assignment and visibility. */
  generalAreaHidden?: boolean;
  /** W03/W04: Presentation specification of the project management for list and board (personal deviation in the browser) */
  display: ProjectDisplayDto;
  /** W10: Emergency blocking of external accesses (visible only to project management, otherwise zero) */
  externalLock: { by: string | null; at: string; reason: string } | null;
  /** Audit F07: short purpose of the project (overview), zero = not maintained */
  purpose: string | null;
  /** ADR 0345: fixed label in the project, e.g. “No patient data here” (zero = none) */
  dataNotice: string | null;
  /** ADR 0350: place of the project (construction site, venue, property) – label, address and directions note */
  site: ProjectSiteDto | null;
  /** 0.155 (ADR 0157): cards set for the overview (zero = preselection) */
  overviewCards?: OverviewCard[] | null;
  overviewBlocks?: string[] | null;
  /** ADR 0334: Widgets of the overview (zero = previous structure from overviewBlocks) */
  overviewWidgets?: OverviewWidget[] | null;
  /** Project status (overview), zero = not set */
  health: ProjectHealthDto | null;
  /** P17: offered as a template in the workspace */
  template: boolean;
  /** ADR 0104: Draft template – last published version (zero = not published) */
  templateRelease?: { version: number; publishedAt: string } | null;
  /** P20: who can create release links */
  sharing: SharingMode;
  /** ADR 0215: Defined “Respond in the course” for tasks from comments (zero = take over from the workspace) */
  commentTaskReply: boolean | null;
  /** P24: phase and planned period (days, zero = open) */
  phase: ProjectPhase;
  startDate: string | null;
  endDate: string | null;
  /** Templates (ADR 0062): quiet reference to the first meaningful step; dates/rolls/building blocks available */
  firstStep?: string | null;
  planned?: boolean;
  /** ADR 0093: Issue of a project series (lobby shows the series, the project itself remains an island) */
  series?: { id: string; edition: number } | null;
  /** ADR 0087: proposed levels for approval procedures (persons from the roles of the template) */
  approvalPreset?: { name: string; mode: 'all' | 'any'; approverIds: string[] }[] | null;
}

export interface ProjectHealthDto {
  kind: ProjectHealth;
  note: string | null;
  by: string | null;
  at: string;
  /** 0.322: Image of the project status (library or GET /api/projects/:pid/status-image?v=...) */
  imageUrl?: string | null;
  /** Percentage of image point: vertical (imageFocus) and horizontal (imageFocusX) */
  imageFocus?: number;
  imageFocusX?: number;
}
/** 0.322: Project status – note with paragraphs (previously 280 characters) */
export const HEALTH_NOTE_MAX = 2000;

/** Project map in the lobby */
export interface ProjectCardDto extends ProjectDto {
  /** Attention signals for visible areas only. No amounts or risk details. */
  budgetDeficit?: true;
  highRisk?: true;
  openTasks: number;
  doneTasks: number;
  lastActivityAt: string;
  /** P24: open tasks with event before today (visible) */
  overdueTasks: number;
  /** P24: next open milestone (visible), otherwise zero */
  nextMilestone: { id: string; title: string; dueDate: string } | null;
  /** P24: Project management (for filters and display) */
  leads: { userId: string; name: string }[];
  /** ADR 0122: personal favorite */
  favorite: boolean;
  /** ADR 0122: own teams working in this project (for the team filter) – never foreign teams */
  teams: { id: string; name: string }[];
  /** ADR 0124: personal lobby folder (zero = top level) */
  folderId: string | null;
  /** ADR 0248: effective cover image as address (zero = none) */
  coverUrl?: string | null;
  /** ADR 0249: vertical focus of the cover picture (percent) */
  coverFocus?: number;
}

/** P24: timeline of the lobby – for each project span of dates and milestones (only visible) */
export interface PortfolioRowDto {
  projectId: string;
  /** Early/latest start or maturity date of visible tasks */
  first: string | null;
  last: string | null;
  milestones: { id: string; title: string; dueDate: string; done: boolean }[];
}
export interface PortfolioDto {
  /** “Today” in the time zone of the instance */
  today: string;
  items: PortfolioRowDto[];
}

/** Easy entry (briefing, expiration A): only the name is mandatory */
export const createProjectInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  name: nameSchema,
  color: colorSchema.optional(),
  starter: z.object({ moveCompleted: z.boolean() }).optional(),
}))();
export type CreateProjectInput = z.infer<typeof createProjectInput>;

export const updateProjectInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    name: nameSchema,
    color: colorSchema.nullable(),
    archived: z.boolean(),
    /** P9: Tools (order = display), start page, status */
    tools: z.array(z.enum(PROJECT_TOOLS)).max(PROJECT_TOOLS.length),
    home: z.enum(PROJECT_HOMES),
    /** W07: Order of the tool bar (incl. 'tasks'); not connected is ignored */
    order: z.array(z.enum(PROJECT_HOMES)).max(PROJECT_HOMES.length),
    generalAreaPosition: z.string().min(1).max(200).nullable(),
    generalAreaHidden: z.boolean(),
    /** W03/W04: Display specification (zero = back to the initial state) */
    display: z.object({ list: listDisplaySchema, board: boardDisplaySchema }).nullable(),
    purpose: z.string().trim().max(280).nullable(),
    dataNotice: z.string().trim().max(200).nullable(),
    site: projectSiteSchema.nullable(),
    /** 0.155 (ADR 0157): Cards of the overview (order = display; zero = preselection from the tools) */
    overviewBlocks: z.array(z.enum(['steps','pinned','state','signals','statistics','journal','upcoming','activity'])).max(8).nullable(),
    overviewCards: z.array(z.enum(OVERVIEW_CARDS)).max(OVERVIEW_CARDS.length).nullable(),
    overviewWidgets: z.array(overviewWidgetSchema).max(OVERVIEW_MAX_WIDGETS).nullable(),
    health: z
      .object({
        kind: z.enum(PROJECT_HEALTH),
        note: z.string().trim().max(HEALTH_NOTE_MAX).nullable(),
        /** 0.322: Image on the project status – photo of the library or own image (data URL); zero removed, missing = remains */
        image: z.union([z.string().max(330_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/), z.string().max(160).refine(isProjectPhotoUrl)]).nullable().optional(),
        imageFocus: z.number().int().min(0).max(100).optional(),
        /** 0.322.1: horizontal pixel (photos of the library are 3:1 and are cropped laterally) */
        imageFocusX: z.number().int().min(0).max(100).optional(),
      })
      .nullable(),
    /** P17: offer as a template in the workspace */
    template: z.boolean(),
    sharing: z.enum(SHARING_MODES),
    commentTaskReply: z.boolean().nullable(),
    /** P24 */
    phase: z.enum(PROJECT_PHASES),
    startDate: daySchema.nullable(),
    endDate: daySchema.nullable(),
    /** P25: capital letters; the old one remains valid as a reference */
    key: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(PROJECT_KEY_PATTERN, '2–6 Buchstaben oder Ziffern, am Anfang ein Buchstabe')),
  }),
}))();
export type UpdateProjectInput = z.infer<typeof updateProjectInput>;

export interface ProjectMemberDto {
  manageTools?: boolean;
  userId: string;
  name: string;
  /** Protected image address; missing in older offline data or without profile photo. */
  image?: string | null;
  email: string;
  role: z.infer<typeof projectRoleSchema>;
  version: number;
  /** N01: Link guest – name self-specified, no email (then empty) */
  viaLink?: boolean;
  /** ADR 0063: Member access profile (missing = unrestricted) */
  profile?: { access: GuestAccess; onlyAssigned: boolean; ownCreated: boolean; material: boolean; intake?: 'all' | 'assigned'; /** ADR 0236: zero = all */ tools?: ScopeTool[] | null };
}

/**
 * ADR 0103: “Why does this person have access?” – all sources of access and limits in plain text (only
 * management or the person himself) no content access.
 */
export type AccessReasonKind = 'workspace' | 'project' | 'team' | 'coordinate' | 'profile' | 'grant' | 'tasks' | 'until' | 'link' | 'role' | 'hidden';
export interface AccessExplanationDto {
  userId: string;
  name: string;
  role: z.infer<typeof projectRoleSchema>;
  /** a sentence: what the person sees and can do */
  summary: string;
  reasons: { kind: AccessReasonKind; text: string }[];
}

/** Audit 0.36 F02: bringing several people into the project at once (e.g. a team) – one-off takeover */
export const addProjectMembersInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  userIds: z.array(z.string().min(1).max(100)).min(1).max(100),
  role: z.enum(PROJECT_MEMBER_ROLES).default('member'),
  /** adopted from this team: its current members are considered “seen” (no indication) */
  teamId: uuidSchema.optional(),
}))();
export interface AddProjectMembersResultDto {
  added: ProjectMemberDto[];
  /** not taken over (already in the project, guest, blocked, not in the workspace) */
  skipped: { userId: string; reason: 'member' | 'guest' | 'suspended' | 'unknown' }[];
}

/** Audit 0.36 F02: Team from the perspective of a project – who would join, who is already there, who is not */
export interface ProjectTeamDto {
  id: string;
  name: string;
  /** organizationally assigned to the project (administration → teams) */
  assigned: boolean;
  /**
   * ADR 0169 (W4): `left` = previously taken over by this team, now no longer in the team – stays a project
   * member until someone explicitly changes the access
   */
  members: { userId: string; name: string; email: string; status: 'new' | 'member' | 'lead' | 'guest' | 'unavailable' | 'left' }[];
  /** assigned team: new team members who are not yet in the project and have not been hidden */
  unseen: string[];
}

/**
 * ADR 0169 (W4): Preview before “Remove from the project” – only numbers. Open responsibilities are solved
 * (sole responsibility = task remains without responsible), contributions are preserved under the name, open
 * approvals and upcoming assignments must be reassigned.
 */
export interface MemberRemovalDto {
  openTasks: number;
  soleAssignee: number;
  /** Only the project lead receives visible transfer candidates and pending requests. */
  handover?: { signature: string; tasks: { id: string; title: string }[] };
  approvals?: { id: string; title: string; blockedAfterRemoval: boolean; runId: string | null }[];
  pendingApprovals: number;
  upcomingShifts: number;
  comments: number;
  timeEntries: number;
  /** Taken over a team (team name only for the management) */
  viaTeams: string[];
}

export const addProjectMemberInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  userId: z.string().min(1).max(100),
  role: z.enum(PROJECT_MEMBER_ROLES).default('member'),
}))();
export const updateProjectMemberInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ role: z.enum(PROJECT_MEMBER_ROLES), manageTools: z.boolean(), profile: memberProfileSchema.nullable() }),
}))();

/* ---------- Lists and statuses ---------- */

export interface TaskListDto {
  icon?: SymbolId | null;
  color?: string | null;
  display?: ProjectDisplayDto | null;
  ownWorkflow?: boolean;
  id: string;
  projectId: string;
  /** Progress in the list header (P8): Top-level tasks */
  openCount?: number;
  doneCount?: number;
  /** null = the automatically created first list (Rule R6: without visible selection, as long as it is the only one) */
  name: string | null;
  position: string;
  /** Range (P14), zero = General */
  areaId: string | null;
  version: number;
}

export interface TaskStatusDto {
  icon?: SymbolId | null;
  listId?: string | null;
  id: string;
  name: string;
  category: (typeof STATUS_CATEGORIES)[number];
  position: string;
  color: string | null;
  /** Indication limit for open cards in column (P9), zero = no */
  wipLimit: number | null;
  version: number;
}

/** `id` optional from the browser (audit F04: list and first task in a train over the starting basket) */
export const createListInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema.optional(), name: nameSchema, areaId: uuidSchema.nullable().optional() }))();
export const updateListInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ name: nameSchema, icon: z.enum(SYMBOL_IDS).nullable(), color: colorSchema.nullable(), display: z.object({ list: listDisplaySchema, board: boardDisplaySchema }).nullable() }),
}))();

/** Resort list: specify neighbors, the position is calculated by the server */
export const moveListInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
}))();

/**
 * Merge list (return for “Add list”): all tasks move in order to the end of the destination list, IDs and links
 * remain; the empty list is hidden (archived), nothing is deleted.
 */
export const mergeListInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, targetListId: uuidSchema, mapping: z.record(uuidSchema, uuidSchema).optional() }))();

export const listWorkflowInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  own: z.boolean(),
  /** When returning, assignment of the previous columns to the project specification. */
  mapping: z.record(uuidSchema, uuidSchema).optional(),
}))();

/** Create board column (status); without specifying before the first completed column */
export const createStatusInput = /* @__PURE__ */ (() => z.object({
  listId: uuidSchema.nullable().optional(),
  opId: opIdSchema,
  name: nameSchema,
  category: z.enum(STATUS_CATEGORIES).default('active'),
  afterId: uuidSchema.optional(),
}))();
export const updateStatusInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  // ADR 0126: Column meaning (open / in work / completed) – change over “completed” only when the column is empty
  patch: patchOf({ name: nameSchema, icon: z.enum(SYMBOL_IDS).nullable(), color: colorSchema.nullable(), wipLimit: z.number().int().min(1).max(WIP_LIMIT_MAX).nullable(), category: z.enum(STATUS_CATEGORIES) }),
}))();
/** Move board column (P9) */
export const moveStatusInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
}))();
/** Remove status: his tasks change to the target status (nothing disappears) */
/**
 * W-R05 ADR 0173: Remove column checks the target prerequisites for each task `mode: 'allowed'` (Move only
 * allowed – the column remains with the rest) or `override` (Guide, only rules with permitted exception,
 * logged). `expectedPlan` from the preview.
 */
export const removeStatusInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  targetStatusId: uuidSchema,
  mode: z.enum(['all', 'allowed']).default('all'),
  override: z.object({ reason: z.string().trim().min(3).max(500) }).optional(),
  expectedPlan: z.string().max(64).optional(),
}))();
export interface StatusRemovalDto {
  targetStatusId: string;
  /** Tasks that meet the prerequisites of the goal (or only trigger indications) */
  allowed: number;
  /** blocked tasks – title only if the person sees the task */
  blocked: { id: string; title: string | null; problems: TransitionProblemDto[]; reason: string }[];
  /** All locks allow an exception through the line */
  exceptionAllowed: boolean;
  planKey: string;
}
export interface StatusRemovalResultDto {
  moved: number;
  /** Then the column is left in the column (partial processing) – the column continues to exist */
  kept: number;
  removed: boolean;
}

/* ---------- Tasks ---------- */

/** ADR 0115: Complete and Create Next Step (An Operation) */
export const nextStepInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(500),
  assigneeIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  dueDate: daySchema.nullable().optional(),
}))();

/** ADR 0114: Due date relative to a date */
export interface TaskBindingDto {
  eventId: string;
  offset: number;
  unit: 'days' | 'workdays';
}
export const taskBindingInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  /** zero = release binding (date remains); otherwise binding – with `offset` or the current distance (without `offset`) */
  eventId: uuidSchema.nullable(),
  offset: z.number().int().min(-730).max(730).optional(),
  unit: z.enum(['days', 'workdays']).default('days'),
}))();

export interface TaskDto {
  parentTitle?: string | null;
  id: string;
  /**
   * W-R06 (ADR 0173): only in the response of a status change – text of the target's guidance rules
   * ("...recommends:...").
   */
  transitionHint?: string;
  projectId: string;
  /** P25: serial number in the project – key = project abbreviation + “-” + number */
  number: number;
  listId: string;
  /** List section (P8) */
  sectionId: string | null;
  parentId: string | null;
  title: string;
  description: string | null;
  descriptionDoc?: DescriptionNode | null;
  statusId: string;
  completedAt: string | null;
  startDate: string | null;
  dueDate: string | null;
  /** ADR 0370: optional time at maturity (HH:MM, time zone of the project); only with `dueDate` */
  dueTime: string | null;
  priority: number | null;
  assigneeIds: string[];
  /** Number of visible comments and attachments (package P6) – changes come as task.changed without a new version */
  commentCount: number;
  attachmentCount: number;
  /** P8: Labels, subtasks and checklist (counter) */
  labelIds: string[];
  /** P19: Milestone (Raute) and repetition – the next task arises when you complete it */
  milestone: boolean;
  repeat: Repeat | null;
  /** The next repetition already exists (again, no further finishing is scheduled) */
  repeatSpawned: boolean;
  /** P18: Values of custom fields (Field ID → Value); missing = empty */
  fields: Record<string, FieldValue>;
  /** W03: Accent color (palette) and cover image – image via GET /api/tasks/:id/cover?v=... (never public) */
  accent: ColorValue | null;
  cover: TaskCoverDto | null;
  /** ADR 0114: Due date moves with the date ()`offset` days or working days relative to the beginning; zero = fixed */
  binding?: TaskBindingDto | null;
  /** P26: waiting for these tasks (IDs in the same project) and how many of them are still open */
  dependsOn: string[];
  blockers: number;
  subtaskCount: number;
  subtaskDone: number;
  checklistCount: number;
  checklistDone: number;
  /** P9: pinned on the project overview (for everyone in the project) – not to be confused with “My Day” notes */
  onOverview: boolean;
  position: string;
  /**
   * 0.166 (check W-R02): own order in the board per status, regardless of the list. `null` only for old stock
   * without assignment – is then after all classified cards in list order.
   */
  boardPosition: string | null;
  version: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** W03: Set cover image – image bytes (small thumbnail) in the hull, details in the query */
export const setCoverQuery = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  fileId: uuidSchema,
  y: z.coerce.number().min(0).max(100),
  ratio: z.coerce.number().min(0.2).max(5),
  alt: z.string().trim().max(200).default(''),
}))();

export interface TaskCoverDto {
  fileId: string;
  y: number;
  alt: string;
  ratio: number;
  /** Preview image (cache key) version */
  v: string;
}

const titleSchema = /* @__PURE__ */ (() => z.string().trim().min(1, 'Bitte einen Titel eingeben').max(TASK_TITLE_MAX))();
const prioritySchema = /* @__PURE__ */ (() => z.number().int().min(1).max(4))();
/** P19: all N days/weeks/months/years, from date or from date of completion */
export const repeatSchema = /* @__PURE__ */ (() => z.object({
  unit: z.enum(REPEAT_UNITS), interval: z.number().int().min(1).max(99), basis: z.enum(REPEAT_BASES),
  monthWeek: z.object({ weekday: z.number().int().min(0).max(6), occurrence: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal('last')]) }).strict().optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
  monthDays: z.array(z.number().int().min(1).max(31)).min(1).max(31).optional(),
  monthEnd: z.enum(['last','firstWorkday','lastWorkday']).optional(),
  months: z.array(z.number().int().min(1).max(12)).min(1).max(12).optional(),
  missingDay: z.enum(['last','skip']).optional(),
  nonWorking: z.enum(['skip','next','previous']).optional(),
  until: daySchema.optional(),remaining: z.number().int().min(1).max(9999).optional(),
  exceptions: z.array(daySchema).max(366).optional(),anchor:daySchema.optional(),cursor:daySchema.optional(),
}).strict().superRefine((value,ctx)=>{
  const invalid=(path:string)=>ctx.addIssue({code:'custom',path:[path],message:'Diese Angaben passen nicht zur Wiederholungsregel.'});
  const monthly=value.unit==='month'||value.unit==='year';
  if(value.weekdays&&value.unit!=='week')invalid('weekdays');
  if((value.monthWeek||value.monthDays||value.monthEnd||value.missingDay)&&!monthly)invalid('monthWeek');
  if([value.monthWeek,value.monthDays,value.monthEnd].filter(Boolean).length>1)invalid('monthWeek');
  if(value.months&&value.unit!=='year')invalid('months');
  if(value.nonWorking&&value.unit==='workday')invalid('nonWorking');
  if(value.until&&value.remaining!==undefined)invalid('until');
  if(value.anchor&&value.cursor&&value.cursor<value.anchor)invalid('cursor');
  for(const field of ['weekdays','monthDays','months','exceptions'] as const)if(value[field]&&new Set<string|number>(value[field]).size!==value[field]!.length)invalid(field);
}))();

/** Rule R1: A task needs only one title; everything else is optional */
export const createTaskInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  title: titleSchema,
  listId: uuidSchema.optional(),
  /** Insert after this task (otherwise at the end of the list) */
  afterId: uuidSchema.optional(),
  /** e.g. when creating in a board column; otherwise first open status */
  statusId: uuidSchema.optional(),
  /** List section (P8) */
  sectionId: uuidSchema.optional(),
  /** Sub-task of... (P8, one level) */
  parentId: uuidSchema.optional(),
  dueDate: daySchema.optional(),
  /** ADR 0370: Time at maturity, only together with `dueDate` */
  dueTime: timeSchema.optional(),
  assigneeIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  /** W05: Capture in the table – create values that can be clearly derived from the filter */
  priority: prioritySchema.optional(),
  labelIds: z.array(uuidSchema).max(20).optional(),
  /** Created from My Day: Make a note for the person creating it (package P7) */
  myDay: z.boolean().optional(),
})
  // Stage D: reject unkncustom fields (e.g. `repeat`) instead of silently ignoring them – they are set by PATCH
  .strict())();
export type CreateTaskInput = z.infer<typeof createTaskInput>;

/** Multi-line insert: multiple titles in one operation, in order to the end */
export const createTasksBulkInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  titles: z.array(titleSchema).min(1).max(BULK_MAX),
  listId: uuidSchema.optional(),
}))();

/**
 * 0.63 “Several tasks at once”: plan from the browser (reader in @werft/domain) for ONE project. Columns =
 * status (assigned by name, missing new if `useSourceColumns`); labels by name, missing new. People only
 * project members (`memberMap`).
 */
// Only servers and tests need the scheme: marked as "pure" so that it does not land in the browser's starter package
const importKey = /* @__PURE__ */ z.string().min(1).max(64);
export const importTasksInput = /* @__PURE__ */ (() =>
  z
  .object({
    opId: opIdSchema,
    listId: uuidSchema.optional(),
    /** Target status (board column); without specifying the first open */
    statusId: uuidSchema.optional(),
    sectionId: uuidSchema.optional(),
    useSourceColumns: z.boolean().default(false),
    source: z.enum(['paste', 'text', 'ai', 'csv', 'xlsx', 'planner', 'asana', 'jira', 'todoist', 'ticktick']),
    memberMap: z.record(importKey, uuidSchema.nullable()).default({}),
    plan: z.object({
      columns: z.array(z.object({ key: importKey, title: z.string().trim().min(1).max(200) })).max(50),
      labels: z.array(z.object({ key: importKey, name: z.string().max(40), color: colorValueSchema })).max(50),
      members: z.array(z.object({ key: importKey, name: z.string().trim().min(1).max(200) })).max(100).default([]),
      tasks: z
        .array(
          z.object({
            key: importKey,
            columnKey: importKey,
            externalId: z.string().trim().min(1).max(200).optional(),
            match: z.object({ id: uuidSchema, version: z.number().int().positive(), action: z.enum(['skip', 'update', 'copy']) }).optional(),
            parentKey: importKey.optional(),
            dependsOn: z.array(importKey).max(20).optional(),
            title: titleSchema,
            description: z.string().max(20_000).default(''),
            labelKeys: z.array(importKey).max(20).default([]),
            memberKeys: z.array(importKey).max(20).default([]),
            dueDate: daySchema.nullable().default(null),
            startDate: daySchema.nullable().default(null),
            priority: prioritySchema.nullable().default(null),
            completed: z.boolean().default(false),
            checklist: z.array(z.object({ text: z.string().trim().min(1).max(1000), done: z.boolean() })).max(100).default([]),
          }),
        )
        .min(1)
        .max(BULK_MAX),
    }),
  })
  .strict())();
export type ImportTasksInput = z.infer<typeof importTasksInput>;

/** ADR 0273: options for importing a KaBa project export (`kaba-project-export`, schema 1) into this project */
export const kabaImportOptions = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      listId: uuidSchema.optional(),
      /** KaBa columns become statuses (matched by name); otherwise everything starts in the first open status */
      useSourceColumns: z.boolean().default(true),
      /** person key from the package → project member (or null = keep the name as text) */
      memberMap: z.record(importKey, uuidSchema.nullable()).default({}),
      /** losses (rules, forms, approvals …) were shown and confirmed */
      confirmed: z.literal(true),
    })
    .strict())();
export type KabaImportOptions = z.infer<typeof kabaImportOptions>;

export interface KabaImportPreviewDto {
  exportId: string;
  board: { title: string };
  source: { version: string; exportedAt: string };
  counts: { columns: number; labels: number; cards: number; checklistItems: number; comments: number; files: number; dependencies: number; relations: number; archivedCards: number };
  columns: { key: string; name: string; cards: number }[];
  labels: { name: string; color: string }[];
  /** suggestedUserId: project member with the same e-mail address (only a suggestion, chosen explicitly) */
  people: { key: string; name: string; email: string; cards: number; suggestedUserId: string | null }[];
  /** what the package leaves out (rules, forms …) and what Werft does not take over */
  excluded: string[];
  bytes: number;
  alreadyImported: { at: string } | null;
}

export interface KabaImportResult {
  tasks: number;
  statuses: number;
  labels: number;
  comments: number;
  files: number;
  dependencies: number;
  relations: number;
  /** dependencies that would have formed a cycle and were left out */
  skippedDependencies: number;
  held?: number;
}

export interface ImportTasksResult {
  items: TaskDto[];
  statuses: number;
  labels: number;
  /** Guests do not create status / labels – so many details remained away */
  skipped: number;
  /** ADR 0170: Tasks whose target status was blocked – created in the first open status */
  held?: number;
}

/**
 * ADR 0170 (W3): Requirements for entering a status. `ref` for `field`: `dueDate`, `description`, `priority` or
 * the ID of a separate field.
 */
export const STATUS_RULE_KINDS = ['assignee', 'predecessors', 'approval', 'field'] as const;
export type StatusRuleKind = (typeof STATUS_RULE_KINDS)[number];
export const BUILTIN_RULE_FIELDS = ['dueDate', 'description', 'priority'] as const;
/**
 * W-R04 (ADR 0173): Request for the rule “Approval granted” – the task itself (determination), a file linked to
 * it or a linked page. Valid is only an approval whose checked status is still the current one.
 */
export const APPROVAL_RULE_REFS = ['task', 'file', 'page'] as const;
export type ApprovalRuleRef = (typeof APPROVAL_RULE_REFS)[number];
export const statusRuleInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  id: uuidSchema,
  statusId: uuidSchema,
  kind: z.enum(STATUS_RULE_KINDS),
  ref: z.string().max(64).nullable().optional(),
  mode: z.enum(['hint', 'block']).default('block'),
  exception: z.boolean().default(false),
}))();
export const updateStatusRuleInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ mode: z.enum(['hint', 'block']), exception: z.boolean() }),
}))();
export interface StatusRuleDto {
  id: string;
  statusId: string;
  kind: StatusRuleKind;
  ref: string | null;
  mode: 'hint' | 'block';
  exception: boolean;
  version: number;
  /** Cover missing (field deleted) – a lock rule then locks until it is repaired */
  broken: boolean;
}
/** An unfulfilled requirement – without titles or numbers of hidden content ()`hidden` */
export interface TransitionProblemDto {
  ruleId: string;
  kind: StatusRuleKind | 'broken';
  ref: string | null;
  mode: 'hint' | 'block';
  exception: boolean;
  /** Predecessors that the person does not see are open – only as a general obstacle */
  hidden?: boolean;
  /** W-R04: There is a given approval, but the content has changed since then – let it be removed again */
  stale?: boolean;
}
export interface TaskTransitionsDto {
  statuses: { statusId: string; problems: TransitionProblemDto[] }[];
}

export const updateTaskInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  /** ADR 0170: Transfer with justification – only line, only rules with permitted exception */
  override: z.object({ reason: z.string().trim().min(3).max(500) }).optional(),
  patch: patchOf({
    title: titleSchema,
    description: z.string().max(100_000).nullable(),
    descriptionDoc: z.custom<DescriptionNode>(validDescription, 'Ungültiges Beschreibungsdokument').nullable(),
    statusId: uuidSchema,
    /** Check off: sets the first completed status or back to the first open */
    completed: z.boolean(),
    startDate: daySchema.nullable(),
    dueDate: daySchema.nullable(),
    /** ADR 0370: zero = full day; not allowed without due date; delete due date also deletes the time */
    dueTime: timeSchema.nullable(),
    priority: prioritySchema.nullable(),
    milestone: z.boolean(),
    repeat: repeatSchema.nullable(),
    /** W03: Accent color from the tested palette (zero = none) */
    accent: colorValueSchema.nullable(),
  }),
}))();
export type UpdateTaskInput = z.infer<typeof updateTaskInput>;

/** Competent persons as Delta (such as KaBa): parallel changes of different persons do not overwrite each other */
/** P26: dependencies as delta (“waits”) – maximum DEPENDENCIES_MAX per task */
export const DEPENDENCIES_MAX = 20;
export const changeDependenciesInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  add: z.array(uuidSchema).max(DEPENDENCIES_MAX).default([]),
  remove: z.array(uuidSchema).max(DEPENDENCIES_MAX).default([]),
}))();

/** P26: Task in a dependency (for the details; only visible) */
export interface DependencyTaskDto {
  id: string;
  number: number;
  title: string;
  completed: boolean;
  startDate: string | null;
  dueDate: string | null;
}
export interface DependenciesDto {
  /** What this task is waiting for */
  waitsFor: DependencyTaskDto[];
  /** Who is waiting for this task */
  blocks: DependencyTaskDto[];
}

/** New pre- and follow-up task including dependency in an operation. */
export const relatedTaskInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  title: titleSchema,
  direction: z.enum(['before', 'after']),
  description: z.string().max(100_000).optional(),
  dueDate: daySchema.optional(),
  assigneeIds: z.array(z.string().min(1).max(100)).max(20).optional(),
}).strict())();
export type RelatedTaskInput = z.infer<typeof relatedTaskInput>;
export interface RelatedTaskResult { task: TaskDto; created: TaskDto }

export const changeAssigneesInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  add: z.array(z.string().min(1).max(100)).max(20).default([]),
  remove: z.array(z.string().min(1).max(100)).max(20).default([]),
}))();

/** Move: Target list and neighbors; the final position counts the server */
/**
 * 0.166 (check W-R01/W-R03): Place card in the board – target status and position in one Process. `afterId` =
 * card directly above it, `beforeId` = directly underneath (both in the target status, without the moving
 * card).
 */
export const boardMoveInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  statusId: uuidSchema,
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
  /** ADR 0170: Exception as with the PATCH – only line */
  override: z.object({ reason: z.string().trim().min(3).max(500) }).optional(),
}))();
export type BoardMoveInput = z.infer<typeof boardMoveInput>;

export const moveTaskInput = /* @__PURE__ */ (() => z.object({
  targetStatusId: uuidSchema.optional(),
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  listId: uuidSchema,
  /** Create a target list and move the task in the same operation. */
  createListInArea: z.object({ areaId: uuidSchema.nullable(), name: nameSchema }).strict().optional(),
  /** Section in the destination (zero = without); omitted = retained when changing the list without */
  sectionId: uuidSchema.nullable().optional(),
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
}))();
export type MoveTaskInput = z.infer<typeof moveTaskInput>;

/** Status of a project for initial loading: Structure + Cursor (tasks come page by page via /tasks) */
export interface ProjectSnapshotDto {
  project: ProjectDto;
  /** Areas (P14) with their teams; blank = no area bar */
  areas: AreaDto[];
  lists: TaskListDto[];
  sections: SectionDto[];
  labels: LabelDto[];
  /** Custom fields (P18); empty = nowhere visible */
  fields: CustomFieldDto[];
  statuses: TaskStatusDto[];
  members: ProjectMemberDto[];
  /** P21: former members and guests (names only) */
  formerMembers: FormerMemberDto[];
  cursor: number;
}

export interface TaskPageDto {
  items: TaskDto[];
  /** opaque cursor for the next page; zero = end */
  next: string | null;
  cursor: number;
}

/* ---------- P8: sections, labels, checklists ---------- */

export interface SectionDto {
  id: string;
  listId: string;
  name: string;
  position: string;
  version: number;
}

export const createSectionInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, listId: uuidSchema, name: nameSchema }))();
export const updateSectionInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ name: nameSchema }) }))();
export const moveSectionInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
}))();

export interface LabelDto {
  id: string;
  name: string;
  color: ColorValue;
  version: number;
}

export const createLabelInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, name: z.string().trim().min(1).max(40), color: colorValueSchema }))();
export const updateLabelInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ name: z.string().trim().min(1).max(40), color: colorValueSchema }),
}))();
export const changeLabelsInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  add: z.array(uuidSchema).max(20).default([]),
  remove: z.array(uuidSchema).max(20).default([]),
}))();

export interface ChecklistItemDto {
  id: string;
  taskId: string;
  text: string;
  done: boolean;
  position: string;
  version: number;
}

const checklistText = /* @__PURE__ */ (() => z.string().trim().min(1).max(500))();
export const createChecklistInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, text: checklistText, afterId: uuidSchema.optional() }))();
export const updateChecklistInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ text: checklistText, done: z.boolean() }),
}))();
export const moveChecklistInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, afterId: uuidSchema.nullable().optional(), beforeId: uuidSchema.nullable().optional() }))();

/* ---------- P9: Project overview ---------- */

export interface ProjectOverviewDto {
  /** Open tasks with event today up to 14 days, by event, maximum 5 */
  upcoming: TaskDto[];
  /** Overdue open tasks, last due first, maximum 3 (number in `overdue`) */
  overdueTasks: TaskDto[];
  overdue: number;
  /** Fixed tasks, last attached first */
  pinned: TaskDto[];
  /** Audit F07: pages, files and topics attached (only visible, not in the trash) */
  items: PinnedItemDto[];
  open: number;
  done: number;
  /** Audit 0.36 F08: next open milestone (even after the 14-day window; several on the same day), otherwise empty */
  milestones: TaskDto[];
  /** Audit 0.36 F07: “Needs attention” – only what falters; empty groups do not show the surface */
  attention: OverviewAttentionDto;
}

export interface OverviewAttentionDto {
  /** Open tasks with open predecessor (maximum 3, number in `blocked`) */
  blocked: number;
  blockedTasks: TaskDto[];
  /** Briefing AF15: what a blocked task is waiting for (first open, visible predecessor) */
  waitingOn: { taskId: string; id: string; title: string }[];
  /** urgent (priority urgent/high or in ≤ 3 days due/past due) and without a competent authority */
  unassigned: number;
  unassignedTasks: TaskDto[];
  /** Issues with pending decision (only with discussions) */
  decisions: number;
  decisionTopics: { id: string; title: string }[];
  /** Stage C: open approvals (only visible content) */
  approvals: number;
  approvalItems: { id: string; kind: 'task' | 'page' | 'file'; targetId: string; title: string; approverId: string | null; folderId: string | null }[];
  /** Approval 0.58 F03: open file feedbacks (number) and the files with the most recent open feedback */
  feedback: number;
  feedbackFiles: { id: string; title: string; folderId: string | null; n: number }[];
  /** ADR 0064: new tasks in the input (only who is allowed to edit it) */
  intake?: number;
}

export const pinTaskInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, on: z.boolean() }))();

/**
 * Audit F10: Referring back to a task – where it comes from (topic, response, chat) and which pages link to it.
 */
export interface TaskLinkDto {
  kind: 'topic' | 'post' | 'message' | 'page' | 'task' | 'file';
  id: string;
  /** Subject (for answers: the subject of the answer) */
  topicId: string | null;
  title: string;
}

/**
 * Audit F10: Linking between contents of different tools – a common action “Link”. File ↔ Task remains
 * `file_link` (file, ADR 0014); all other pairs are in `content_link`.
 */
export const LINK_KINDS = ['task', 'page', 'file', 'topic', 'intake', 'event', 'decision', 'goal', 'risk', 'budget', 'contact', 'shift', 'folder', 'journal', 'comment', 'approval'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const linkRefSchema = /* @__PURE__ */ (() => z.object({ kind: z.enum(LINK_KINDS), id: uuidSchema }))();
/** ADR 0122: personal favorite in the lobby */
export const favoriteInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, on: z.boolean() }))();
/** ADR 0124: Personal lobby folder */
export const LOBBY_FOLDER_DEPTH = 3;
export const createLobbyFolderInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, name: z.string().trim().min(1).max(80), parentId: uuidSchema.nullable() }))();
export const updateLobbyFolderInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, name: z.string().trim().min(1).max(80).optional(), parentId: uuidSchema.nullable().optional() }))();
export const placeProjectInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, folderId: uuidSchema.nullable() }))();
/**
 * ADR 0129 (check 0.111 U05): living embedments in notes. The page only stores type and reference; each viewer
 * is re-authorized when viewed. No title, no sum in the page content itself.
 */
export const EMBED_KINDS = ['tasks', 'event', 'budget', 'file'] as const;
export type EmbedKind = (typeof EMBED_KINDS)[number];
export type EmbedDto =
  | { kind: 'tasks'; title: string; /** ADR 0229: only this column (name), otherwise zero */ status: string | null; open: number; done: number; items: { id: string; number: number; title: string; done: boolean; dueDate: string | null }[]; more: number }
  | { kind: 'event'; id: string; title: string; state: string; allDay: boolean; startDay: string | null; endDay: string | null; startTime: string | null; endTime: string | null; location: string | null; onlineUrl: string | null; agenda: number }
  | { kind: 'budget'; currency: string; planCents: number; committedCents: number; actualCents: number; availableCents: number; lines: number }
  | { kind: 'file'; id: string; name: string; version: number; updatedAt: string; approval: 'pending' | 'approved' | 'changes' | null; approvalVersion: number | null };

/** ADR 0125: Trash for projects */
export const trashProjectInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative() }))();
export const purgeProjectInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, confirmName: z.string().max(200) }))();
export interface TrashedProjectDto {
  id: string;
  name: string;
  color: string | null;
  trashedAt: string;
  trashedBy: string | null;
  /** Calendar day from which the project is finally deleted */
  purgeOn: string;
  version: number;
}
/** What is lost in the final deletion and what is still running (preview, purely reading) */
export interface DeletePreviewDto {
  canExportJson?: boolean;
  name: string;
  trashed: boolean;
  purgeOn: string | null;
  content: { tasks: number; pages: number; files: number; bytes: number; topics: number; journal?: number; events: number; contacts: number; intake: number; timeEntries: number; budgetLines: number };
  people: { members: number; guests: number; linkGuests: number };
  running: { shareLinks: number; projectLinks: number; forms: number; rules: number; webhooks: number; openIntake: number; pendingApprovals: number; calendarFeeds: number };
}
export interface LobbyFolderDto {
  id: string;
  parentId: string | null;
  name: string;
  position: string;
}
export const setLinkInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, from: linkRefSchema, to: linkRefSchema, on: z.boolean() }))();

export interface LinkedItemDto {
  /** Comment: Task for the targeted introduction and short context. */
  taskId?: string;
  taskTitle?: string;
  approvalState?: 'pending' | 'approved' | 'changes' | 'withdrawn';
  kind: LinkKind;
  id: string;
  title: string;
  /** Task: Key number; File: Folder (for address) */
  number: number | null;
  folderId: string | null;
  /** done (task) or solved (topic) */
  done: boolean;
  /** Audit 0.36 F09: Topic with fixed decision – its text (abbreviated) */
  decision?: string | null;
  /** ADR 0072: Date – first day (missing for drafts) */
  day?: string | null;
  /**
   * Project Island W11: Relationship from the perspective of the content under consideration – `origin` "made
   * from", `derived` "made from", `review` "for examination" (file with open approval); missing = simply linked
   */
  /** Total approval 0.58: `feedback` = feedback assigned to an existing task, `handles` = processed in this task */
  /** ADR 0115: `next` "Next Step" / `nextOf` "Next Step to", `prep` "Preparation" / `prepFor` "Preparation for" */
  /** ADR 0167 (W1): `needs` "waits" / `neededBy` "Is needed for" (dependence), `bound` "deadline hangs on this date" / `boundTo` "deadline hangs on" */
  relation?: 'origin' | 'derived' | 'review' | 'feedback' | 'handles' | 'next' | 'nextOf' | 'prep' | 'prepFor' | 'cost' | 'costOf' | 'contact' | 'contactFor' | 'shift' | 'shiftFor' | 'material' | 'materialFor' | 'needs' | 'neededBy' | 'bound' | 'boundTo' | 'field' | 'fieldOf' | null;
  /** ADR 0241: Schedule field – name of field (`field` at the task, `fieldOf` at the event) */
  fieldName?: string;
  /** ADR 0243: Terminfeld – ID (for emptying when solving); `linked`: additionally explicitly linked */
  fieldId?: string;
  linked?: boolean;
  /** ADR 0241: on event – Person fields of the task (“Host:...”) */
  fieldValues?: { name: string; value: string }[];
  /** W11: More Reason – Feedback on version n */
  viaFeedback?: number | null;
  /** W11: File – current version and approval status (only visible files) */
  version?: number | null;
  approval?: { state: 'pending' | 'approved' | 'changes'; versionNumber: number | null } | null;
  /** W11: Connection arises from the content itself (task from conversation) – cannot be solved here */
  fixed?: boolean;
  /** ADR 0135: Context roles of this person at this occasion (only with personal data right and view of both ends) */
  roles?: LinkRoleDto[];
}

/**
 * ADR 0135 (briefing package D): role and contribution of a person on an occasion – saved at the relationship,
 * not at the contact. Suggestions plus free designation, several roles per couple. Purely descriptive: no
 * rights, no account, no invitation. `contactId` null = open role (e.g. from a template) still assigned to a
 * person.
 */
export const ROLE_SUGGESTIONS = ['Ansprechperson', 'führt aus', 'liefert', 'prüft', 'koordiniert'] as const;
export const ROLE_TARGET_KINDS = ['task', 'event', 'shift', 'page', 'file', 'topic', 'decision', 'goal', 'risk', 'budget', 'intake', 'folder'] as const;
export type RoleTargetKind = (typeof ROLE_TARGET_KINDS)[number];
export interface LinkRoleDto {
  id: string;
  contactId: string | null;
  target: { kind: RoleTargetKind; id: string };
  role: string;
  contribution: string | null;
  version: number;
}
const roleText = /* @__PURE__ */ (() => z.string().trim().min(1).max(40))();
const contributionText = /* @__PURE__ */ (() => z.string().trim().max(500))();
export const createLinkRoleInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  id: uuidSchema,
  contactId: uuidSchema.nullable(),
  target: z.object({ kind: z.enum(ROLE_TARGET_KINDS), id: uuidSchema }),
  role: roleText,
  contribution: contributionText.nullable().optional(),
}))();
export const updateLinkRoleInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive(),
  patch: patchOf({ role: roleText, contribution: contributionText.nullable(), contactId: uuidSchema }),
}))();
export const deleteLinkRoleInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema }))();

/** Audit F07: contents attached to other tools on the overview (tasks have their own feature) */
export const PIN_KINDS = ['page', 'file', 'topic'] as const;
export type PinKind = (typeof PIN_KINDS)[number];
export const setPinInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, kind: z.enum(PIN_KINDS), targetId: uuidSchema, on: z.boolean() }))();

export interface PinnedItemDto {
  kind: PinKind;
  id: string;
  title: string;
  /** File: Folder (for the preview address) */
  folderId: string | null;
  pinnedAt: string;
}

/** W13 (base): “Your next steps” in the project – own open tasks and approvals waiting for you */
export interface ForMeDto {
  tasks: { id: string; title: string; dueDate: string | null }[];
  approvals: { id: string; kind: 'task' | 'page' | 'file'; targetId: string; title: string; folderId: string | null }[];
}

/**
 * Project Island W12: reasoned next step in the overview (and in the guest entry). Each species has its own
 * statement with occasion, the goal is a visible content, `key` remains the same as long as the situation is
 * the same (personal deferment). `rank`: 0 own pending action, 1 blockage/starting clear, 2 due/note.
 */
export const NEXT_STEP_KINDS = ['approval', 'decide', 'feedback', 'reply', 'ready', 'version', 'unassigned', 'decision', 'due'] as const;
export type NextStepKind = (typeof NEXT_STEP_KINDS)[number];
export interface NextStepDto {
  key: string;
  kind: NextStepKind;
  rank: number;
  target: { kind: 'task' | 'page' | 'file' | 'topic' | 'decision'; id: string; title: string; folderId: string | null };
  /** Number (open feedback) */
  n?: number;
  /** Version covered by a approval and current version */
  version?: number | null;
  current?: number | null;
  /** Date (due) */
  due?: string | null;
  /** the person may perform the appropriate action directly (e.g. assigning responsibility) */
  canAct: boolean;
  /**
   * Approval 0.58 F03: further occasions of the same content, summarized into one line ("due today · no one
   * responsible yet") `kind`.
   */
  also?: NextStepKind[];
}
export interface NextStepsDto {
  items: NextStepDto[];
}

/**
 * ADR 0123 (Review 0.111 U02): Move tasks to another project – with preview (Review)`dryRun`At most 200 tasks
 * (with subtasks) in one operation, completely or not at all.
 */
export const transferTasksInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  taskIds: z.array(uuidSchema).min(1).max(200),
  targetProjectId: uuidSchema,
  targetListId: uuidSchema,
  /** Target is visible to more people than the source – only with explicit confirmation */
  allowWider: z.boolean().optional(),
  /** 0.131 (R06): Values without counterpart in the target are lost – only with explicit confirmation */
  allowLoss: z.boolean().optional(),
  /** 0.131: Read Preview ID – the plan has since changed, 409 `plan_changed` with new preview */
  expectedPlan: z.string().max(80).optional(),
  dryRun: z.boolean().optional(),
}))();
export type TransferTasksInput = z.infer<typeof transferTasksInput>;

export interface TransferPreviewDto {
  /** Tasks that go along (top level), with subtasks number */
  /** Significant status (R05): the completed state is always maintained */
  tasks: { id: string; title: string; subtasks: number; status: { from: string; to: string; fromCategory: 'open' | 'active' | 'done'; toCategory: 'open' | 'active' | 'done' } }[];
  /** not moveable (e.g. open approval) – nothing is moved as long as there are entries; invisible tasks → 404 */
  blocked: { id: string; title: string; reason: 'approval' | 'subtask' }[];
  /** Identifier of this plan – provide it as an `expectedPlan` when executed */
  planKey: string;
  /** Target is more open than the source (confidential area → general area) */
  wider: boolean;
  /** what goes along */
  carried: { subtasks: number; comments: number; attachments: number; checklist: number };
  /** What is assigned or omitted – never silent */
  labels: { kept: string[]; dropped: string[] };
  fields: { kept: string[]; dropped: string[] };
  /** R06: individual values that are not adopted in the target (option missing/ambiguous, person without access) */
  lostValues: { task: string; field: string; value: string; reason: 'option' | 'ambiguous' | 'person' }[];
  assignees: { kept: number; dropped: string[] };
  dropped: { dependencies: number; links: number; fileLinks: number; guestGrants: number };
  /** remains in the previous project (business data), only without reference to tasks */
  stays: { timeEntries: number; budget: number };
  /** R04: running timers on the tasks – are finished when moving, time remains as a draft (names only for the line) */
  runningTimers: { count: number; people: string[] | null };
  /** N01 (0.140): so many people see the tasks in the target that they have not seen before (never name) */
  newReaders: number;
}

export interface TransferResultDto {
  moved: number;
  /** new keys in the target project (old key remains resolvable) */
  tasks: { id: string; key: string }[];
}
