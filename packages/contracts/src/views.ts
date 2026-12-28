import { z } from 'zod';
import { daySchema, type TaskDto } from './projects.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Views (P16): Table and calendar are, like list and board, views of the same tasks, sorting and filtering on
 * the server (even if 10 000 tasks are correct), the calendar reads a period of time.
 */
export const TABLE_SORTS = ['position', 'number', 'title', 'status', 'due', 'start', 'priority', 'created', 'updated', 'list'] as const;
export type TableSort = (typeof TABLE_SORTS)[number] | `f:${string}`;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Sort by own field (P18): “f:<Field ID>” */
const fieldSort = z.custom<`f:${string}`>((v) => typeof v === 'string' && new RegExp(`^f:${UUID}$`).test(v));
export const TABLE_DUE = ['overdue', 'today', 'week', 'none', 'any'] as const;
export type TableDue = (typeof TABLE_DUE)[number];

/** Comage-separated IDs from the address line */
const idList = z.preprocess((v) => (typeof v === 'string' && v ? v.split(',') : undefined), z.array(uuidSchema).max(200).optional());

export const tableQuery = z.object({
  area: z.string().regex(/^(allgemein|[0-9a-f-]{36}!?)$/).optional(),
  sort: z.union([z.enum(TABLE_SORTS), fieldSort]).default('position'),
  dir: z.enum(['asc', 'desc']).default('asc'),
  state: z.enum(['open', 'done', 'all']).default('open'),
  q: z.string().trim().max(100).optional(),
  status: idList,
  lists: idList,
  label: uuidSchema.optional(),
  subtasks: z.literal('1').optional(),
  /** Person (User ID) or “none” = without responsible */
  assignee: z.string().min(1).max(100).optional(),
  /** ADR 0227: Involved contact (ID) or “none” = without participants – only with personal data right, otherwise ignored */
  contact: z.union([uuidSchema, z.literal('none')]).optional(),
  /** ADR 0227: only this role (without capital/case) */
  role: z.string().trim().min(1).max(60).optional(),
  /** 1–4 or “none” */
  priority: z.enum(['1', '2', '3', '4', 'none']).optional(),
  due: z.enum(TABLE_DUE).optional(),
  /** P19: only milestones */
  milestone: z.enum(['1']).optional(),
  /** Audit 0.36 F07: only tasks with an open predecessor */
  blocked: z.enum(['1']).optional(),
  /** Audit 0.36 F07: urgent – priority urgent/high or in ≤ 3 days due (also past due) */
  urgent: z.enum(['1']).optional(),
  /** Audit F05: neither start nor date (“not yet scheduled” under the timeline) */
  unplanned: z.enum(['1']).optional(),
  /** P18: Filter to a field "<Field ID>:<Value>" - Selection value, person, "true" or "none" (empty) */
  field: z.string().regex(new RegExp(`^${UUID}:[A-Za-z0-9_@.-]{1,100}$`)).optional(),
  /** today in the person’s time zone (for “overdue”, “this week”) */
  today: daySchema.optional(),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type TableQuery = z.infer<typeof tableQuery>;

export interface TaskTablePageDto {
  items: TaskDto[];
  /** Total hits (for "more loading" and the header) */
  total: number;
  /** Per-list totals for the same filtered state, before pagination. */
  listCounts?: { listId: string; total: number }[];
}

export const calendarQuery = z
  .object({
    from: daySchema,
    to: daySchema,
    lists: idList,
    /** P26 (timeline): all tasks whose time period (start date) touches the window, not just the event */
    span: z.enum(['1']).optional(),
  })
  .refine((x) => x.from <= x.to, { message: 'Ungültiger Zeitraum' });

export interface CalendarDto {
  /** Tasks (including subtasks and completed tasks) with event in the period */
  items: TaskDto[];
}

/** Personal calendar subscription (ICS) for a project; the address is only available when you create */
export interface CalendarFeedDto {
  active: boolean;
  createdAt: string | null;
  url?: string;
}

/* ---------- P25: saved views ---------- */

/** Filter of a saved view (table). `assignee: "me"` = who opens the view. */
export const viewFiltersSchema = z
  .object({
    sort: z.union([z.enum(TABLE_SORTS), fieldSort]).optional(),
    dir: z.enum(['asc', 'desc']).optional(),
    done: z.boolean().optional(),
    q: z.string().trim().max(100).optional(),
    status: z.string().max(40).optional(),
    assignee: z.string().max(100).optional(),
    label: z.string().max(40).optional(),
    priority: z.enum(['', '1', '2', '3', '4', 'none']).optional(),
    due: z.enum(['', ...TABLE_DUE]).optional(),
    field: z.string().max(140).optional(),
    milestones: z.boolean().optional(),
    blocked: z.boolean().optional(),
    urgent: z.boolean().optional(),
    /** ADR 0227: involved contact or “none”, optionally with role */
    contact: z.string().max(40).optional(),
    role: z.string().max(60).optional(),
  })
  .strict();
export type ViewFilters = z.infer<typeof viewFiltersSchema>;

export interface SavedViewDto {
  id: string;
  projectId: string;
  name: string;
  filters: ViewFilters;
  /** visible to everyone in the project (otherwise only to me) */
  shared: boolean;
  ownerId: string;
  /** may I change/delete (owner; also shared the project management) */
  mine: boolean;
  version: number;
}

export const createViewInput = z.object({ opId: opIdSchema, name: z.string().trim().min(1).max(60), filters: viewFiltersSchema, shared: z.boolean().default(false) });
export const updateViewInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int(),
  patch: patchOf({ name: z.string().trim().min(1).max(60), filters: viewFiltersSchema, shared: z.boolean() }),
});
