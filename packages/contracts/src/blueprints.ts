import { z } from 'zod';
import { isProjectPhotoUrl } from './projectPhotos.js';
import { FIELD_KINDS, PLAN_PRESETS, PROJECT_TOOLS, STATUS_CATEGORIES } from '@werft/domain';
import { colorSchema, colorValueSchema, daySchema, repeatSchema } from './projects.js';
import { fieldOptionSchema } from './fields.js';
import { viewFiltersSchema } from './views.js';
import { nameSchema, opIdSchema } from './common.js';
import type { ProjectDto } from './projects.js';
import { formFieldSchema } from './intake.js';
import { RECIPE_KEYS } from './automations.js';

/**
 * Template catalogue G01/G05/G13 (ADR 0062): Provided, versioned templates as a validated manifest. A manifest
 * describes a working context (notes, tasks, folders, relationships), roles and named deadlines; when used,
 * normal Werft content with new IDs is created`key` apply only in the manifesto, no real people, no guest
 * links, no active rules or recipients.
 */
export const BLUEPRINT_CATEGORIES = ['team', 'events', 'education', 'club', 'communication', 'design', 'it', 'people', 'service', 'steering'] as const;
export type BlueprintCategory = (typeof BLUEPRINT_CATEGORIES)[number];
/**
 * ADR 0337: industries as a second axis beside the kind of work. A template may name up to four; templates without an
 * industry are general and always listed. The administration can hide industries from the catalog (never from
 * existing projects or direct links).
 */
export const BLUEPRINT_INDUSTRIES = [
  'construction', 'architecture', 'gardening', 'it', 'agency', 'photography', 'media', 'wedding', 'public', 'realestate',
  'insurance', 'automotive', 'hospitality', 'healthcare', 'legal', 'manufacturing', 'energy', 'nonprofit', 'education',
] as const;
export type BlueprintIndustry = (typeof BLUEPRINT_INDUSTRIES)[number];
/** Catalog keys: T01–T999 */
export const BLUEPRINT_KEY = /^T\d{2,3}$/;
export const blueprintIndustriesInput = z.object({ opId: opIdSchema, hidden: z.array(z.enum(BLUEPRINT_INDUSTRIES)).max(BLUEPRINT_INDUSTRIES.length) }).strict();
export interface BlueprintIndustriesDto {
  hidden: BlueprintIndustry[];
  /** templates per industry in the shipped catalog */
  counts: Partial<Record<BlueprintIndustry, number>>;
}
export const RIGHTS_PROFILES = ['R1', 'R2', 'R3', 'R4', 'R5'] as const;
export type RightsProfile = (typeof RIGHTS_PROFILES)[number];

const key = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
/** Date relative to a designated reference date; working days = Monday–Friday without workspace holidays (ADR 0102) */
export const anchorRuleSchema = z.object({ anchor: key, offset: z.number().int().min(-730).max(730), unit: z.enum(['days', 'workdays']).default('days') });
export type AnchorRule = z.infer<typeof anchorRuleSchema>;

const ref = z.object({ kind: z.enum(['task', 'page', 'folder', 'event', 'goal', 'risk', 'budget']), key });

export const blueprintTaskSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  list: key.optional(),
  description: z.string().max(4000).optional(),
  checklist: z.array(z.string().min(1).max(200)).max(30).optional(),
  subtasks: z.array(z.string().min(1).max(200)).max(20).optional(),
  due: anchorRuleSchema.optional(),
  start: anchorRuleSchema.optional(),
  /**
   * ADR 0118: Preparation for a date of the template – in addition to `due` (same deadline as the date): the task
   * is bound to the date (ADR 0114), walks with it and shows “Preparation for”.
   */
  bind: key.optional(),
  milestone: z.boolean().optional(),
  /** Then, the people who are responsible for the change will not change their rights. */
  role: key.optional(),
  dependsOn: z.array(key).max(10).optional(),
  /** 0.98 (ADR 0098): Classification – section of the list, labels and values of custom fields of the template, priority, repetition */
  section: key.optional(),
  labels: z.array(key).max(10).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  fields: z.record(key, z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
  repeat: repeatSchema.optional(),
  /**
   * ADR 0345: first due date on a calendar day – the next of these months (day clipped to the month's end) on or
   * after installation. For yearly or seasonal work (“every year in March”); never together with `due`.
   */
  onDate: z
    .object({ months: z.array(z.number().int().min(1).max(12)).min(1).max(12), day: z.number().int().min(1).max(31) })
    .refine((x) => new Set(x.months).size === x.months.length, 'Monate doppelt')
    .optional(),
});
export type BlueprintTask = z.infer<typeof blueprintTaskSchema>;

/** ADR 0345: next calendar date on or after `from` (YYYY-MM-DD) in one of `months` on `day` (clipped to the month's end) */
export function nextOnDate(from: string, onDate: { months: number[]; day: number }): string {
  let y = Number(from.slice(0, 4));
  for (let i = 0; i < 26; i++) {
    const m = ((Number(from.slice(5, 7)) - 1 + i) % 12) + 1;
    if (i > 0 && m === 1) y++;
    if (!onDate.months.includes(m)) continue;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const d = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(onDate.day, last)).padStart(2, '0')}`;
    if (d >= from) return d;
  }
  return from;
}

export const blueprintPageSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  area: key.optional(),
  /** simple outline: “#”, “##”, “-” (list), “[ ]” (check point), otherwise paragraph; space separating */
  body: z.string().max(8000),
  /** Captured notes preserve rich formatting through the existing Markdown importer. */
  format: z.literal('markdown').optional(),
});

/**
 * W5 (ADR 0074): Date of a template – days relative to deadlines (`start`, optional `end`), full-time or with
 * time (installation zone). Without a deadline set, a draft is created; the rule is maintained and the deadline
 * moves with the deadline (remain manually postponed).
 */
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const blueprintEventSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  start: anchorRuleSchema,
  end: anchorRuleSchema.optional(),
  startTime: timeOfDay.optional(),
  endTime: timeOfDay.optional(),
  location: z.string().max(200).optional(),
  area: key.optional(),
});
export type BlueprintEvent = z.infer<typeof blueprintEventSchema>;
/** Rule on event (stored in `project_event.anchor_rule`) */
export interface EventAnchorRule {
  start: AnchorRule;
  end?: AnchorRule;
  startTime?: string;
  endTime?: string;
}

/**
 * Supplementary report “template compatibility”: capabilities instead of mere “module available”. `available` =
 * present in Werft and used in the template; `planned` = not yet available – is only mentioned as planned (with
 * the manual transitional solution), never offered as a finished function.
 */
export const CAPABILITY_KEYS = ['intake', 'forms', 'mail', 'rules', 'approvals', 'events', 'participation', 'budget', 'resources', 'goals', 'time', 'chains', 'baseline'] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];
const capabilitySchema = z.object({ key: z.enum(CAPABILITY_KEYS), state: z.enum(['available', 'planned']), note: z.string().max(240) });

/** Form draft of a template – always created as a draft (never public) */
export const blueprintFormSchema = z.object({ key, title: z.string().min(1).max(200), intro: z.string().max(4000).default(''), confirm: z.string().max(1000).default(''), area: key.optional(), fields: z.array(formFieldSchema).min(1).max(40), verifyEmail: z.boolean().optional() });
/** Rule of a template – always created paused; lists/areas about keys of the template */
export const blueprintRuleSchema = z.object({ key, recipe: z.enum(RECIPE_KEYS), name: z.string().min(1).max(120), params: z.record(z.string(), z.unknown()).default({}), list: key.optional(), area: key.optional(), form: key.optional() });

/** ADR 0353: a row of a template run sheet */
const blueprintRunRowSchema = z.object({
  kind: z.enum(['item', 'section']).default('item'),
  title: z.string().min(1).max(200),
  minutes: z.number().int().min(0).max(1440).default(0),
  fixed: timeOfDay.optional(),
  who: z.string().max(120).default(''),
  place: z.string().max(200).default(''),
  cue: z.string().max(1000).default(''),
  extra: z.record(z.string().min(1).max(40), z.string().max(300)).default({}),
});

const contentSchema = {
  areas: z.array(z.object({ key, name: z.string().min(1).max(80), visibility: z.enum(['open', 'team']).default('open') })).default([]),
  lists: z.array(z.object({ key, name: z.string().min(1).max(80), area: key.optional(), sections: z.array(z.object({ key, name: z.string().min(1).max(80) })).max(12).optional() })).default([]),
  folders: z.array(z.object({ key, name: z.string().min(1).max(80), area: key.optional() })).default([]),
  tasks: z.array(blueprintTaskSchema).default([]),
  pages: z.array(blueprintPageSchema).default([]),
  /** Relationships; `origin: true` = `from` is the occasion ("Originated from") */
  links: z.array(z.object({ from: ref, to: ref, origin: z.boolean().optional(), meaning: z.enum(['next', 'prep']).optional() })).default([]),
  forms: z.array(blueprintFormSchema).default([]),
  rules: z.array(blueprintRuleSchema).default([]),
  events: z.array(blueprintEventSchema).default([]),
  /** W6 templates (ADR 0087): budget items without amount – planned in the project */
  budget: z.array(z.object({ key, title: z.string().min(1).max(200), category: z.string().max(80).optional(), area: key.optional() })).default([]),
  /** Resources (rooms, materials, vehicles) – booked in the project */
  resources: z.array(z.object({ key, name: z.string().min(1).max(200), kind: z.enum(['room', 'material', 'vehicle', 'other']), units: z.number().int().min(1).max(10000).default(1), bufferMinutes: z.number().int().min(0).max(1440).default(0), area: key.optional() })).default([]),
  /** Objectives with measurement criterion (values enter the project) */
  goals: z.array(z.object({ key, title: z.string().min(1).max(300), criterion: z.string().max(1000).optional(), unit: z.string().max(40).optional(), area: key.optional() })).default([]),
  /** Risks with first assessment (1 low · 2 medium · 3 high) */
  risks: z.array(z.object({ key, title: z.string().min(1).max(300), cause: z.string().max(2000).optional(), event: z.string().max(2000).optional(), impact: z.string().max(2000).optional(), probability: z.number().int().min(1).max(3), severity: z.number().int().min(1).max(3), area: key.optional() })).default([]),
  /** Proposal for approval procedures (G10): stages with roles of the template – nothing starts automatically */
  approvalSteps: z.array(z.object({ name: z.string().min(1).max(80), mode: z.enum(['all', 'any']), roles: z.array(key).max(10).default([]) })).max(5).default([]),
  /** 0.98 (ADR 0098): Draft conversation – new topic (agenda/question) of the person creating; never copied histories or foreign authors */
  topics: z.array(z.object({ key, title: z.string().min(1).max(200), body: z.string().max(4000), area: key.optional(), decision: z.boolean().optional() })).max(10).default([]),
  /** ADR 0353: run sheets at an event – rows by duration (or fixed time), own columns; the day follows the event */
  runSheets: z.array(z.object({ key, title: z.string().min(1).max(200), event: key, start: timeOfDay.optional(), /** ADR 0354: day of a multi-day event – n days after its first day, or its last day */ dayOffset: z.number().int().min(0).max(60).default(0), fromEnd: z.boolean().default(false), area: key.optional(), columns: z.array(z.string().min(1).max(40)).max(8).default([]), rows: z.array(blueprintRunRowSchema).min(1).max(80) })).max(4).default([]),
  /** ADR 0353: material and rental lists (optionally at an event) – quantities are a starting point */
  materialLists: z.array(z.object({ key, title: z.string().min(1).max(200), event: key.optional(), area: key.optional(), rows: z.array(z.object({ name: z.string().min(1).max(200), qty: z.number().int().min(0).max(100_000).default(1), group: z.string().max(60).default(''), supplier: z.string().max(120).default(''), note: z.string().max(500).default('') })).min(1).max(120) })).max(4).default([]),
  /** ADR 0353: guest list settings of an event – name of the choice, options, own details, tables */
  /** ADR 0357: plans (seating, room, site) – a starting layout, optionally at an event */
  floorPlans: z.array(z.object({ key, title: z.string().min(1).max(200), preset: z.enum(PLAN_PRESETS).default('empty'), event: key.optional(), area: key.optional(), notes: z.string().max(2000).default('') })).max(4).default([]),
  guestLists: z.array(z.object({ event: key, choiceLabel: z.string().min(1).max(40).default('Menü'), options: z.array(z.string().min(1).max(40)).max(12).default([]), fields: z.array(z.object({ name: z.string().min(1).max(40), kind: z.enum(['check', 'text']) })).max(6).default([]), tables: z.array(z.object({ name: z.string().min(1).max(60), seats: z.number().int().min(1).max(40), shape: z.enum(['round', 'long']).default('round'), note: z.string().max(200).default('') })).max(40).default([]) })).max(4).default([]),
};

/** 0.98: Filter of a template view – like saved views, but label/field over key of the template ()`feld:wert` */
export const blueprintViewFiltersSchema = viewFiltersSchema
  .omit({ status: true, label: true, field: true, q: true })
  .extend({ label: key.optional(), field: z.string().regex(/^[a-z][a-z0-9-]{0,40}:[A-Za-z0-9_@.-]{1,100}$/).optional() })
  .strict();
export type BlueprintViewFilters = z.infer<typeof blueprintViewFiltersSchema>;

/** G13 Working block: selectable addition (when creating or later “add block”) */
export const blueprintModuleSchema = z.object({
  key,
  name: z.string().min(1).max(80),
  summary: z.string().max(300),
  /** Pre-selected at the time of creation */
  defaultOn: z.boolean().default(false),
  /** required, still missing capabilities (G codes) – then described as a manual bridge, never faked */
  bridge: z.string().max(300).optional(),
  /** Tools that the module switches on (called in the preview) */
  tools: z.array(z.enum(PROJECT_TOOLS)).default([]),
  /** Offer only for projects from these versions of the template (e.g. retrofitting of older projects) */
  onlyFor: z.array(z.number().int().positive()).optional(),
  /**
   * ADR 0338: may be added again and again after the project exists (episode, construction phase, shooting day). Not offered
   * at installation; each run carries its own label and its own key dates (`instanceAnchors`).
   */
  repeatable: z.boolean().default(false),
  /** what one run is called, e.g. „Folge“ – the label suggestion becomes „Folge 2“ */
  unit: z.string().min(1).max(40).optional(),
  /** key dates created anew for every run („Abgabe der Folge · Folge 2“); tasks of the module may refer to them */
  instanceAnchors: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).max(3).default([]),
  ...contentSchema,
});
export type BlueprintModule = z.infer<typeof blueprintModuleSchema>;

export const blueprintSchema = z.object({
  /** Bundled default photo, saved as the new project's own appearance on installation. */
  coverUrl: z.string().max(160).refine(isProjectPhotoUrl).optional(),
  key: z.string().regex(BLUEPRINT_KEY),
  contentVersion: z.number().int().positive(),
  schemaVersion: z.literal(1),
  name: z.string().min(1).max(80),
  category: z.enum(BLUEPRINT_CATEGORIES),
  /** ADR 0337: industries the template is made for (empty = general) */
  industries: z.array(z.enum(BLUEPRINT_INDUSTRIES)).max(4).default([]),
  summary: z.string().max(300),
  /** Working Person’s Perspective and Result */
  forWhom: z.string().max(200),
  result: z.string().max(200),
  keywords: z.array(z.string()).default([]),
  purpose: z.string().max(280),
  /** ADR 0345: fixed data notice in the project (e.g. “No patient data here”) */
  dataNotice: z.string().max(200).optional(),
  /** ADR 0350: the project has a place – its name (Baustelle, Objekt, Location …); the address is asked in the project */
  site: z.string().min(1).max(40).optional(),
  tools: z.array(z.enum(PROJECT_TOOLS)).default([]),
  home: z.enum(['tasks', ...PROJECT_TOOLS]).default('tasks'),
  rights: z.enum(RIGHTS_PROFILES),
  rightsText: z.string().max(400),
  firstStep: z.string().max(160),
  /** Procedure in stations (“Briefing → Draft →...”) */
  flow: z.array(z.string().max(60)).max(10),
  roles: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).default([]),
  anchors: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).default([]),
  statuses: z.array(z.object({ name: z.string().min(1).max(40), category: z.enum(STATUS_CATEGORIES) })).optional(),
  /** 0.98 (ADR 0098): Labels, custom fields (without “person” – no real people) and shared views of the table */
  labels: z.array(z.object({ key, name: z.string().min(1).max(40), color: colorValueSchema })).max(30).default([]),
  fields: z.array(z.object({ key, name: z.string().min(1).max(40), kind: z.enum(FIELD_KINDS).exclude(['person']), options: z.array(fieldOptionSchema).max(30).optional() })).max(20).default([]),
  views: z.array(z.object({ key, name: z.string().min(1).max(60), filters: blueprintViewFiltersSchema })).max(10).default([]),
  ...contentSchema,
  pins: z.array(z.object({ kind: z.literal('page'), key })).default([]),
  modules: z.array(blueprintModuleSchema).default([]),
  capabilities: z.array(capabilitySchema).default([]),
  /** Change note of the current version (for projects from older versions) */
  changes: z.string().max(400).optional(),
  /** honest limits: what (still) remains manual */
  manual: z.array(z.string().max(240)).default([]),
  acceptance: z.string().max(400),
  /**
   * ADR 0171 (W5): continuous work route – per step, which tool it carries, what is created and what remains
   * consciously separate; `manual` = here, voting by hand remains necessary.
   */
  workpath: z
    .array(z.object({ title: z.string().min(1).max(80), tool: z.enum(['tasks', ...PROJECT_TOOLS]), creates: z.string().max(240), separate: z.string().max(240).optional(), manual: z.boolean().optional() }))
    .max(10)
    .default([]),
});
export type Blueprint = z.infer<typeof blueprintSchema>;

export interface BlueprintSummaryDto {
  coverUrl?: string;
  key: string;
  name: string;
  category: BlueprintCategory;
  industries: BlueprintIndustry[];
  summary: string;
  forWhom: string;
  keywords: string[];
  tools: string[];
  rights: RightsProfile;
  tasks: number;
  contentVersion: number;
  /** Catalog modal (0.97.0): additional counters for tile and detail */
  pages: number;
  events: number;
  /** Recommended to start (the twelve first in the developer report) */
  recommended: boolean;
  /** Building blocks that are not yet available (only called “planned”) */
  planned: number;
  /** last used by me (ISO time) or zero */
  lastUsedAt: string | null;
}

export type BlueprintDto = Blueprint;

export const blueprintSetupSchema = z.object({
  name: nameSchema,
  color: colorSchema.nullable().optional(),
  /** Dates (keys → day); missing remain as a plan */
  anchors: z.record(z.string(), daySchema.nullable()).default({}),
  /** Specialist roles (key → person in the workspace); missing remain visible open */
  roles: z.record(z.string(), z.string().min(1).max(100).nullable()).default({}),
  /** ADR 0103: Professional role → Team of the workspace (instead of one person); team members are responsible, not authorized */
  roleTeams: z.record(z.string(), z.string().uuid().nullable()).default({}),
  modules: z.array(z.string()).max(20).default([]),
});
export const planBlueprintInput = blueprintSetupSchema.extend({ name: nameSchema.optional().default('Vorschau') });
export const installBlueprintInput = blueprintSetupSchema.extend({ opId: opIdSchema });
export type InstallBlueprintInput = z.infer<typeof installBlueprintInput>;

/** Preview without writing effect: what is created, what is not, which dates, which people come into the project */
export interface BlueprintPlanDto {
  counts: { tasks: number; subtasks: number; checklist: number; pages: number; folders: number; areas: number; lists: number; links: number; milestones: number; forms: number; rules: number; events: number; budget: number; resources: number; goals: number; risks: number; sections: number; labels: number; fields: number; views: number; topics: number; runSheets?: number; materialLists?: number; guestLists?: number; floorPlans?: number };
  dated: { title: string; date: string; anchor: string; milestone: boolean }[];
  /** Dates without a set deadline – remain as a plan */
  planned: number;
  /** Dates before today – without date (no deadlines in the past) */
  past: { title: string; date: string }[];
  /** by role assignment of new project members (rights: member) */
  members: { userId: string; name: string; roles: string[] }[];
  openRoles: string[];
  /** F03: Tools that the project gets (basic package + selected building blocks) */
  tools: string[];
  notCreated: string[];
}

/* ---------- in the project: deadlines, roles, building blocks ---------- */

export interface ProjectAnchorDto {
  key: string;
  name: string;
  date: string | null;
  archived?: boolean;
}
export interface ProjectRoleDto {
  key: string;
  name: string;
  userId: string | null;
  archived?: boolean;
  /** ADR 0103: instead a team */
  teamId?: string | null;
}
export interface ProjectPlanDto {
  /** `latestVersion` > `contentVersion`: newer version in the catalogue (project remains unchanged; building blocks can be supplemented) */
  blueprint: { key: string; name: string; contentVersion: number; latestVersion: number; changes: string | null } | null;
  anchors: ProjectAnchorDto[];
  roles: ProjectRoleDto[];
  /** Building blocks of the template: installed or supplementable */
  modules: { key: string; name: string; summary: string; installed: boolean; bridge: string | null; tools: string[]; forms: number; rules: number; events: number }[];
  firstStep: string | null;
  /** F03: Tools of installed building blocks missing from the project – repair only on request */
  missingTools: string[];
  /**
   * Check 0.111 (ADR 0121): Set up as targeted next steps – only for the line, only out of plan. Completed steps
   * remain visible as “completed”; without open steps, the card disappears.
   */
  setup?: SetupStepDto[];
  /** ADR 0171: Work route of the installed version (empty for older versions or without a template) */
  workpath: { title: string; tool: string; creates: string; separate?: string; manual?: boolean }[];
  version: number;
}

export interface SetupStepDto {
  kind: 'anchor' | 'role' | 'tools' | 'form' | 'rule';
  /** Date/role key, form or rule ID */
  key: string;
  label: string;
  done: boolean;
}

export const setAnchorInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), date: daySchema.nullable() });
/** Preview when postponing a deadline */
export interface AnchorShiftDto {
  changes: { taskId: string; title: string; from: string | null; to: string | null; field: 'due' | 'start' }[];
  /** Hand-set dates – remain unchanged */
  fixed: { taskId: string; title: string; date: string | null; field: 'due' | 'start' }[];
  past: { taskId: string; title: string; date: string }[];
  /** ADR 0074: Dates from template rules – wander along; stay hand-shifted and cancelled */
  events?: { eventId: string; title: string; from: string | null; to: string | null }[];
  eventsFixed?: { eventId: string; title: string; date: string | null }[];
}
export const setRoleInput = z
  .object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), userId: z.string().min(1).max(100).nullable(), teamId: z.string().uuid().nullable().optional() })
  .refine((x) => !(x.userId && x.teamId), 'Person oder Team – nicht beides');
export const addModuleInput = z.object({ opId: opIdSchema });

export interface InstalledBlueprintResultDto {
  project: ProjectDto;
}
