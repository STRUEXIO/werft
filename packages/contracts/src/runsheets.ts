import { z } from 'zod';
import { TIME_PATTERN, isTimeZone } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- ADR 0342: run sheet (“Minute Direction”) in the events tool ---------- */

export const RUNSHEET_ROWS_MAX = 200;
/** ADR 0346: own columns of a run sheet (e.g. “light”, “sound”, “camera”) */
export const RUNSHEET_COLUMNS_MAX = 8;
export const runSheetColumnSchema = z.object({ id: z.string().min(1).max(40), name: z.string().trim().min(1, 'Bitte einen Spaltennamen angeben').max(40) });
export type RunSheetColumn = z.infer<typeof runSheetColumnSchema>;
const columnsSchema = z
  .array(runSheetColumnSchema)
  .max(RUNSHEET_COLUMNS_MAX, `Höchstens ${RUNSHEET_COLUMNS_MAX} eigene Spalten`)
  .refine((c) => new Set(c.map((x) => x.id)).size === c.length, 'Spalten doppelt');
const timeSchema = z.string().regex(TIME_PATTERN, 'Uhrzeit als HH:MM');

/** A row: programme item (duration, optional fixed start) or a section heading without time */
export const runSheetRowSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(['item', 'section']).default('item'),
  title: z.string().trim().max(200),
  minutes: z.number().int().min(0).max(1440).default(0),
  fixed: timeSchema.nullable().default(null),
  /** trade / service provider responsible on the day („Catering“, „DJ“, „Technik“) */
  who: z.string().trim().max(120).default(''),
  place: z.string().trim().max(200).default(''),
  /** cue or announcement (“Announcement: Please take a seat”) */
  cue: z.string().trim().max(1000).default(''),
  /** ADR 0346: values of the sheet's own columns (column id → text) */
  extra: z.record(z.string().min(1).max(40), z.string().trim().max(300)).refine((x) => Object.keys(x).length <= RUNSHEET_COLUMNS_MAX, 'Zu viele Werte').default({}),
});
export type RunSheetRow = z.infer<typeof runSheetRowSchema>;
const rowsSchema = z
  .array(runSheetRowSchema)
  .max(RUNSHEET_ROWS_MAX, `Höchstens ${RUNSHEET_ROWS_MAX} Zeilen`)
  .refine((r) => new Set(r.map((x) => x.id)).size === r.length, 'Zeilen doppelt');

export interface RunSheetLive {
  /** row running now (null when finished) */
  currentId: string | null;
  startedAt: string | null;
  /** actual starts in the order they happened */
  log: { rowId: string; at: string }[];
  finishedAt: string | null;
}

export const createRunSheetInput = z.object({
  opId: opIdSchema,
  id: uuidSchema.optional(),
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
  day: daySchema,
  start: timeSchema,
  areaId: uuidSchema.nullable().optional(),
  /** ADR 0352: the event the plan belongs to */
  eventId: uuidSchema.nullable().optional(),
  rows: rowsSchema.optional(),
});
export const updateRunSheetInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({
    title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
    day: daySchema,
    start: timeSchema,
    timeZone: z.string().max(64).refine(isTimeZone, 'Unbekannte Zeitzone'),
    notes: z.string().trim().max(5000),
    rows: rowsSchema,
    columns: columnsSchema,
    eventId: uuidSchema.nullable(),
  }),
});
/** ADR 0354: copy a plan for another day (default: the next day) */
export const copyRunSheetInput = z.object({ opId: opIdSchema, id: uuidSchema.optional(), day: daySchema.optional() });
/** Live control on the day: start the first item, next, back one step, finish/reset. `from` = current row as seen. */
export const runSheetLiveInput = z.object({ opId: opIdSchema, action: z.enum(['start', 'next', 'back', 'reset']), from: z.string().max(40).nullable() });
export const removeRunSheetInput = z.object({ opId: opIdSchema });

export interface RunSheetDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  day: string;
  start: string;
  timeZone: string;
  notes: string;
  rows: RunSheetRow[];
  columns: RunSheetColumn[];
  live: RunSheetLive | null;
  /** ADR 0352: the event and its confirmed guest numbers (counts only, no names) */
  eventId: string | null;
  guests: GuestNumbersDto | null;
  /** ADR 0354: the day follows the event – n days after its first day, or its last day (null = moves along only) */
  dayFrom: 'start' | 'end' | null;
  dayOffset: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** What a share link shows: the plan and its live state – no member names, no area */
export interface PublicRunSheetDto {
  title: string;
  day: string;
  start: string;
  timeZone: string;
  notes: string;
  rows: RunSheetRow[];
  columns: RunSheetColumn[];
  live: RunSheetLive | null;
  /** ADR 0352: guest numbers of the linked event (counts only) */
  guests: GuestNumbersDto | null;
  /** ADR 0350: place of the project with directions, when filled in */
  site: { label: string; address: string; note: string } | null;
  updatedAt: string;
  pdfUrl: string;
  /** ADR 0346: the plan as Excel file */
  xlsxUrl: string;
  dataUrl: string;
}

/** ADR 0346: import of a table (Excel or CSV) – append to or replace the rows */
export const RUNSHEET_IMPORT_MODES = ['append', 'replace'] as const;
export interface RunSheetImportDto {
  sheet: RunSheetDto;
  imported: number;
  /** recognised columns: header → field („Zeit“ → time, „Licht“ → own column) */
  mapping: { header: string; field: string }[];
  warnings: string[];
}

/** ADR 0352: numbers for catering and service from the guest list – never names */
export interface GuestNumbersDto {
  eventId: string;
  eventTitle: string;
  persons: number;
  children: number;
  choiceLabel: string;
  choices: { label: string; n: number }[];
  checks: { name: string; n: number }[];
  /** persons with a note (diet, accessibility) – details in the guest list */
  withNotes: number;
}
