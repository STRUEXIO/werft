import { z } from 'zod';
import type { NotificationDto } from './collab.js';
import { opIdSchema, uuidSchema } from './common.js';
import type { TaskDto } from './projects.js';

/* ---------- My Day (Package P7) ---------- */

export interface MyDayProjectDto {
  id: string;
  name: string;
  /** P25: Abbreviation for task keys */
  key: string;
  color: string | null;
  /** Cursor of the project stream at the time of reading – for the live subscription */
  cursor: number;
}

export interface MyTaskDto extends TaskDto {
  /** Personally “marked for today” */
  pinned: boolean;
  /** Briefing AF16: earmarked from this day (e.g. tomorrow); zero = immediately */
  pinnedFor?: string | null;
  /** Briefing AF16: order in the daily focus (smaller = further up) */
  pinRank?: number | null;
  pinnedAt?: string | null;
  /** Name of the list if the project has several */
  listName: string | null;
  /** Subtask: Title of the higher task (P8) */
  parentTitle?: string | null;
}

export interface MyDayDto {
  projects: MyDayProjectDto[];
  /** Open tasks: assigned to me or reserved by me */
  items: MyTaskDto[];
  /** today (time zone of request) done by me or on my tasks */
  doneToday: MyTaskDto[];
  /** Unread mentions */
  mentions: NotificationDto[];
}

export const myDayInput = z.object({
  opId: opIdSchema,
  on: z.boolean(),
  /** Briefing AF16: “note for tomorrow” – calendar day of the person */
  forDay: z.iso.date().nullable().optional(),
});
export const myDayOrderInput = z.object({ opId: opIdSchema, taskIds: z.array(uuidSchema).max(200) });

/* ---------- Search / Command Palette (Package P7) ---------- */

export interface SearchResultDto {
  approvals?: { id: string; title: string; projectId: string; state: string; versionNumber: number | null; createdAt: string }[];
  comments?: { id: string; title: string; taskId: string; taskTitle: string; projectId: string }[];
  decisions?: { id: string; title: string; projectId: string }[];
  /** 0.315: Votes (title or description) */
  polls?: { id: string; title: string; projectId: string; projectName: string; closed: boolean }[];
  journal?: { id: string; title: string; projectId: string; projectName: string }[];
  events?: { id: string; title: string; projectId: string; projectName: string }[];
  contacts?: { id: string; title: string; projectId: string; projectName: string }[];
  projects: { id: string; name: string; color: string | null; archived: boolean }[];
  /** P25: `key` = task key (course-42); an exact key is in front */
  tasks: { id: string; key: string; title: string; projectId: string; projectName: string; completed: boolean }[];
  /** Project filing (P11) files – only from projects where the filing is connected */
  files: { id: string; name: string; projectId: string; projectName: string; folderId: string | null }[];
  /** Pages (P12) – Title or content, only from projects with connected notes; `excerpt` when hit in text */
  pages: { id: string; title: string; projectId: string; projectName: string; excerpt: string | null }[];
  /** Conversation topics (P13) – title or opening text, only with connected conversations */
  topics: { id: string; title: string; projectId: string; projectName: string; resolved: boolean }[];
}

/* ---------- Briefing "Jobby" AF08/AF10: Notes per person ---------- */

export interface HintsDto {
  /** Product tips (situational suggestions and introductions); technical errors are never switched off */
  tips: boolean;
  /** Per note key: done, rejected or this type switched off */
  states: Record<string, 'done' | 'dismissed' | 'off'>;
}
export const setHintInput = z.object({
  opId: opIdSchema,
  key: z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:-]+$/),
  state: z.enum(['done', 'dismissed', 'off']).nullable(),
});

/** Briefing “Jobby” AF14: most recently self-opened content (“Continue working”) */
export const RECENT_KINDS = ['task', 'page', 'file', 'topic'] as const;
export type RecentKind = (typeof RECENT_KINDS)[number];
export interface RecentItemDto {
  kind: RecentKind;
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  /** Recent area e.g. `kommentare` for tasks */
  context: string | null;
  usedAt: string;
}
export const touchRecentInput = z.object({
  opId: opIdSchema,
  kind: z.enum(RECENT_KINDS),
  id: uuidSchema,
  context: z
    .string()
    .regex(/^[a-z-]{1,40}$/)
    .nullable()
    .optional(),
});

/* ---------- 0.156 (ADR 0158): My day personal building blocks ---------- */

/** Building blocks of My day; standard: focus, today’s agenda, Wait for me (only appear filled) */
export const MY_DAY_BLOCKS = ['focus', 'agenda', 'waiting', 'recent', 'done'] as const;
export type MyDayBlock = (typeof MY_DAY_BLOCKS)[number];
export const myDayPrefsSchema = z.object({
  blocks: z.array(z.object({ key: z.enum(MY_DAY_BLOCKS), on: z.boolean() })).max(MY_DAY_BLOCKS.length),
  compact: z.boolean(),
  /** filtered out projects – the surface calls them so that the missing does not look like “done” */
  hiddenProjects: z.array(uuidSchema).max(200),
  /** 0.205.0 (ADR 0212): Grouping of tasks – by date (standard) or by project */
  groupBy: z.enum(['date', 'project']).optional(),
  /** 0.205.0 (ADR 0212): “Turn Now” – a task marked as currently in progress, applies only to this day */
  current: z.object({ taskId: uuidSchema, projectId: uuidSchema, day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable().optional(),
});
export type MyDayPrefs = z.infer<typeof myDayPrefsSchema>;
export const DEFAULT_MY_DAY_PREFS: MyDayPrefs = {
  blocks: [
    { key: 'focus', on: true },
    { key: 'agenda', on: true },
    { key: 'waiting', on: true },
    { key: 'recent', on: false },
    { key: 'done', on: false },
  ],
  compact: false,
  hiddenProjects: [],
};
/** Missing building blocks at the back (with default value) supplement, double remove */
export function normalizeMyDayPrefs(p: Partial<MyDayPrefs> | null | undefined): MyDayPrefs {
  const seen = new Set<string>();
  const blocks = (p?.blocks ?? []).filter((b) => (MY_DAY_BLOCKS as readonly string[]).includes(b.key) && !seen.has(b.key) && seen.add(b.key));
  for (const d of DEFAULT_MY_DAY_PREFS.blocks) if (!seen.has(d.key)) blocks.push({ ...d });
  return { blocks, compact: !!p?.compact, hiddenProjects: [...new Set(p?.hiddenProjects ?? [])], groupBy: p?.groupBy === 'project' ? 'project' : 'date', current: p?.current ?? null };
}
export const myDayPrefsInput = z.object({ opId: opIdSchema, prefs: myDayPrefsSchema });

/** Scheduled today: own events (responsible / involved) and tasks – no task hook */
export interface MyDayAgendaItemDto {
  kind: 'event' | 'shift';
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  allDay: boolean;
  /** Local time of the person */
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  /** ADR 0231: only for events */
  onlineUrl?: string | null;
  /** Function at the event or “assignment” */
  role: string | null;
}

/** Wait for Me: Approvals and Decisions I Should Make */
export interface MyDayWaitingDto {
  kind: 'approval' | 'decision';
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  /** Approval: content to be accepted */
  target: { kind: string; id: string; folderId: string | null } | null;
  due: string | null;
}

export interface MyDayBlocksDto {
  prefs: MyDayPrefs;
  /** R156-06: Projects with entries in Agenda/Waiting – with cursor for live matching */
  projects: { id: string; cursor: number }[];
  agenda: MyDayAgendaItemDto[];
  waiting: MyDayWaitingDto[];
  recent: RecentItemDto[];
}
