/**
 * Status of a task always belongs to a category. „Done“ always means: category `done` and `completedAt` set
 * (like KaBa `isDone`) – never „last column“.
 */
export const STATUS_CATEGORIES = ['open', 'active', 'done'] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export const DEFAULT_STATUSES: ReadonlyArray<{ name: string; category: StatusCategory }> = [
  { name: 'Offen', category: 'open' },
  { name: 'In Arbeit', category: 'active' },
  { name: 'Erledigt', category: 'done' },
];

/** `guest` (P15) only via guest releases – never via “Add member” */
export const PROJECT_ROLES = ['lead', 'member', 'guest'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export const PROJECT_MEMBER_ROLES = ['lead', 'member'] as const;

export const TASK_TITLE_MAX = 500;
/** Multi-line insertion: at most as many tasks at once */
export const BULK_MAX = 200;

/**
 * Decompose text from the clipboard into task titles (P2: multi-line paste). Blank lines are removed, bullet
 * points and checkbox marks at the beginning of the line are removed.
 */
export function splitTitles(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•–]|\d+[.)]|\[[ xX]?\])\s+/, '')
        .replace(/^\s*\[[ xX]?\]\s*/, '')
        .trim(),
    )
    .filter(Boolean)
    .map((l) => l.slice(0, TASK_TITLE_MAX));
}

/** Priority (package P8): 1 = urgent... 4 = low; zero = none (the normal case, rule R2) */
export const PRIORITIES = [1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Palette colours (quick selection, tested light/dark variants). ADR 0134: next to each colour as #RRGGBB */
export const LABEL_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink', 'gray'] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

/** Custom fields (P18): fixed, small selection of species – the species is fixed when creating */
/** ADR 0239: `event` = reference to a date of the project (date wanders with) */
export const FIELD_KINDS = ['text', 'number', 'date', 'select', 'person', 'checkbox', 'event'] as const;
/** ADR 0239: maximum number of people in a multi-selected field */
export const FIELD_PERSONS_MAX = 20;
/**
 * ADR 0238: Where a field of people takes its choice – members of the project (determination), people without
 * an account (contacts from the People tool) or both.
 */
export const PERSON_SOURCES = ['members', 'contacts', 'both'] as const;
export type PersonSource = (typeof PERSON_SOURCES)[number];
export const allowsContacts = (s: PersonSource | null | undefined) => s === 'contacts' || s === 'both';
export const allowsMembers = (s: PersonSource | null | undefined) => !s || s === 'members' || s === 'both';
export type FieldKind = (typeof FIELD_KINDS)[number];
export const FIELDS_MAX = 30;
export const FIELD_OPTIONS_MAX = 50;
export const FIELD_TEXT_MAX = 2000;

export const CHECKLIST_MAX = 300;

/**
 * Tools that a project can add beyond tasks (package P9, concept “tools per +”). Tasks are always there.
 * Further tools (documents, files, discussions) follow in stage 2.
 */
/** ADR 0064: `intake` = project entrance (off by default, never for guests) */
/** ADR 0071: `approvals` = Release Register (approvals and decisions, off by default) */
export const PROJECT_TOOLS = ['overview', 'files', 'docs', 'talk', 'intake', 'approvals', 'events', 'people', 'budget', 'resources', 'goals', 'time', 'journal', 'polls', 'plans'] as const;
/** P20: who is allowed to create release links in the project; "off" shuts down all links */
export const SHARING_MODES = ['members', 'leads', 'off'] as const;
export type SharingMode = (typeof SHARING_MODES)[number];
export const SHARE_KINDS = ['page', 'file', 'folder', 'task', 'journal', 'runsheet', 'plan'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export type ProjectTool = (typeof PROJECT_TOOLS)[number];

/**
 * Tool registry (W1, ADR 0070). The server snapshot, activation preview and web client share visibility rules.
 * Register new tools here first. 'all' respects area and sharing permissions. 'material' requires material
 * access (ADR 0063). 'members' includes leads and members at all levels. 'editors' includes leads and members
 * with edit rights. Neither includes guests. For sensitive personal, cost or request data, the activation
 * preview identifies who cannot see the tool.
 */
export type ToolAudience = 'all' | 'material' | 'members' | 'editors';
export interface ToolMeta {
  audience: ToolAudience;
  sensitive: boolean;
}
export const TOOL_REGISTRY: Record<ProjectTool, ToolMeta> = {
  journal: { audience: 'material', sensitive: false },
  /** ADR 0307: Votes and events – all in the project (guests after approval), participation by area */
  polls: { audience: 'all', sensitive: false },
  /** ADR 0357: Plans (seat, room, location plans) – all in the project by area, guests by release; draw with “Edit” */
  plans: { audience: 'all', sensitive: false },
  overview: { audience: 'all', sensitive: false },
  files: { audience: 'material', sensitive: false },
  docs: { audience: 'material', sensitive: false },
  talk: { audience: 'material', sensitive: false },
  intake: { audience: 'editors', sensitive: true },
  approvals: { audience: 'all', sensitive: false },
  events: { audience: 'all', sensitive: false },
  /** ADR 0080: Personal data additionally only with separate right (direction + unlocked members) */
  people: { audience: 'editors', sensitive: true },
  /** ADR 0082: amounts for processors only, by item by area */
  budget: { audience: 'editors', sensitive: true },
  /** ADR 0083: Planning only editors; everyone else sees in the tool only their own inserts */
  resources: { audience: 'all', sensitive: false },
  /** ADR 0084: Register for management and members (any level) – guests never */
  goals: { audience: 'members', sensitive: false },
  /** ADR 0085: own times; all persons only for the line */
  time: { audience: 'members', sensitive: true },
};
/**
 * ADR 0235: Tools that project management releases guests and project links individually. Tasks are always
 * included; tools that guests never see anyway (entrance, budget, people, goals, time) are not available.
 */
export const GUEST_TOOLS = ['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans'] as const satisfies readonly ProjectTool[];
export type GuestTool = (typeof GUEST_TOOLS)[number];
/** ADR 0063/0235: Material tools – if none is released, applies “Material from” */
export const MATERIAL_TOOLS = ['docs', 'files', 'talk', 'journal'] as const satisfies readonly GuestTool[];
export const isGuestTool = (x: string): x is GuestTool => (GUEST_TOOLS as readonly string[]).includes(x);
/**
 * ADR 0237: Tools with personal, request, cost or planning data. Members see them by level or by their own
 * right (and the management can de-select them); guests only if explicitly checked – never via “all”.
 */
export const DATA_TOOLS = ['intake', 'budget', 'people', 'resources'] as const satisfies readonly ProjectTool[];
export type DataTool = (typeof DATA_TOOLS)[number];
export const isDataTool = (x: string): x is DataTool => (DATA_TOOLS as readonly string[]).includes(x);
/** For guests completely hidden, until explicitly hooked (assignments see guests as before for themselves – the planning is only hooked) */
export const GUEST_OPT_IN = ['intake', 'budget', 'people'] as const satisfies readonly DataTool[];
export const isGuestOptIn = (x: string) => (GUEST_OPT_IN as readonly string[]).includes(x);
export const LINK_DATA_TOOLS = ['budget', 'resources'] as const satisfies readonly DataTool[];
/** Selectable for guests with an account or for project links */
export const GUEST_CHOICES = [...GUEST_TOOLS, ...DATA_TOOLS] as const;
export type GuestChoice = (typeof GUEST_CHOICES)[number];
export const LINK_CHOICES = [...GUEST_TOOLS, ...LINK_DATA_TOOLS] as const;
/**
 * ADR 0236/0237: Tools that can be de-selected from a member’s access profile – as with guests, goals & risks,
 * time and data tools (which also retain their previous rule).
 */
export const MEMBER_TOOLS = [...GUEST_TOOLS, 'goals', 'time', ...DATA_TOOLS] as const satisfies readonly ProjectTool[];
export type ScopeTool = (typeof MEMBER_TOOLS)[number];
export const isScopeTool = (x: string): x is ScopeTool => (MEMBER_TOOLS as readonly string[]).includes(x);
function normalizeTools<T extends string>(all: readonly T[], full: readonly string[], tools: readonly string[] | null | undefined): T[] | null {
  if (!tools) return null;
  const set = new Set(tools);
  const out = all.filter((x) => set.has(x));
  return out.length === full.length && full.every((x) => set.has(x)) ? null : out;
}
/**
 * Clean up saved selection of a guest: only known tools, without duplicates, fixed order. null = all usual
 * guest tools (without data tools - they are always explicitly in the list).
 */
export function normalizeGuestTools(tools: readonly string[] | null | undefined): GuestChoice[] | null {
  return normalizeTools(GUEST_CHOICES, GUEST_TOOLS, tools);
}
/** ADR 0237: Project link – without persons and entrance */
export function normalizeLinkTools(tools: readonly string[] | null | undefined): GuestChoice[] | null {
  return normalizeTools(LINK_CHOICES, GUEST_TOOLS, tools);
}
/** ADR 0236: same for a member's access profile (zero = all) */
export function normalizeMemberTools(tools: readonly string[] | null | undefined): ScopeTool[] | null {
  return normalizeTools(MEMBER_TOOLS, MEMBER_TOOLS, tools);
}

/** Who sees a tool – `stage` is the level (guest or member with profile), `material` false = “material from” */
export interface ToolViewer {
  lead: boolean;
  guest: boolean;
  stage: 'view' | 'comment' | 'execute' | 'edit';
  material: boolean;
  /** ADR 0235/0236: Guests and members with access profile – shared tools (missing/zero = all) */
  tools?: readonly string[] | null;
}
export function toolVisible(tool: ProjectTool, v: ToolViewer): boolean {
  if (v.lead) return true;
  if (v.tools && isScopeTool(tool) && !v.tools.includes(tool)) return false;
  // ADR 0237: Guests only see data tools when explicitly released
  if (v.guest && isGuestOptIn(tool)) return !!v.tools?.includes(tool);
  const a = TOOL_REGISTRY[tool].audience;
  if (a === 'all') return true;
  if (a === 'material') return v.material;
  if (a === 'members') return !v.guest;
  return !v.guest && v.stage === 'edit';
}

/** Project status on the overview: in the plan / endangered / critical */
export const PROJECT_HEALTH = ['on_track', 'at_risk', 'critical'] as const;
export type ProjectHealth = (typeof PROJECT_HEALTH)[number];
/** P24: Project phase (lobby groups, portfolio) without ‘running’. */
export const PROJECT_PHASES = ['planned', 'active', 'done'] as const;
export type ProjectPhase = (typeof PROJECT_PHASES)[number];

/** WIP limit per board column (Note, no lock) */
export const WIP_LIMIT_MAX = 999;

/* ---------- P25: Task Keys ---------- */

/** Project abbreviation: 2–6 capital letters/digits, starting with one letter (course, SOM, MV26) */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

/** Abbreviations from the project name: initial letters from three words, otherwise the first four characters */
export function deriveProjectKey(name: string): string {
  const plain = name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  const words = plain.split(/[^A-Z0-9]+/).filter(Boolean);
  let key = words.length >= 3 ? words.map((w) => w[0]).join('').slice(0, 4) : words.join('').slice(0, 4);
  if (!/^[A-Z]/.test(key)) key = `P${key}`;
  key = key.slice(0, 6);
  return key.length >= 2 ? key : (key + 'RJ').slice(0, 3);
}

/** Free abbreviation: attach digit when occupying (SOM → SOM2...) */
export function uniqueProjectKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const n = String(i);
    const k = base.slice(0, 6 - n.length) + n;
    if (!taken.has(k)) return k;
  }
  return base;
}

/** “course-42” → { key, number } (capitalisation/case not matter) */
export function parseTaskKey(s: string): { key: string; number: number } | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,7})\s*$/.exec(s);
  return m ? { key: m[1]!.toUpperCase(), number: Number(m[2]) } : null;
}

/** Red cells on the three-by-three probability and impact matrix. */
export const HIGH_RISK_SCORE = 6;
