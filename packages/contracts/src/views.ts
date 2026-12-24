import { z } from 'zod';
import { daySchema, type TaskDto } from './projects.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Ansichten (P16): Tabelle und Kalender sind – wie Liste und Board – Ansichten derselben Aufgaben. Die Tabelle
 * sortiert und filtert auf dem Server (auch bei 10 000 Aufgaben richtig), der Kalender liest einen Zeitraum.
 */
export const TABLE_SORTS = ['position', 'number', 'title', 'status', 'due', 'start', 'priority', 'created', 'updated', 'list'] as const;
export type TableSort = (typeof TABLE_SORTS)[number] | `f:${string}`;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Sortieren nach eigenem Feld (P18): „f:<Feld-ID>“ */
const fieldSort = z.custom<`f:${string}`>((v) => typeof v === 'string' && new RegExp(`^f:${UUID}$`).test(v));
export const TABLE_DUE = ['overdue', 'today', 'week', 'none', 'any'] as const;
export type TableDue = (typeof TABLE_DUE)[number];

/** Kommagetrennte IDs aus der Adresszeile */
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
  /** Person (User-ID) oder „none“ = ohne Zuständige */
  assignee: z.string().min(1).max(100).optional(),
  /** ADR 0227: beteiligter Kontakt (ID) oder „none“ = ohne Beteiligte – nur mit Personendaten-Recht, sonst ignoriert */
  contact: z.union([uuidSchema, z.literal('none')]).optional(),
  /** ADR 0227: nur diese Rolle (ohne Groß-/Kleinschreibung) */
  role: z.string().trim().min(1).max(60).optional(),
  /** 1–4 oder „none“ */
  priority: z.enum(['1', '2', '3', '4', 'none']).optional(),
  due: z.enum(TABLE_DUE).optional(),
  /** P19: nur Meilensteine */
  milestone: z.enum(['1']).optional(),
  /** Audit 0.36 F07: nur Aufgaben mit offenem Vorgänger */
  blocked: z.enum(['1']).optional(),
  /** Audit 0.36 F07: dringend – Priorität dringend/hoch oder in ≤ 3 Tagen fällig (auch überfällig) */
  urgent: z.enum(['1']).optional(),
  /** Audit F05: weder Beginn noch Termin („Noch nicht eingeplant“ unter der Zeitachse) */
  unplanned: z.enum(['1']).optional(),
  /** P18: Filter auf ein Feld „<Feld-ID>:<Wert>“ – Auswahlwert, Person, „true“ oder „none“ (leer) */
  field: z.string().regex(new RegExp(`^${UUID}:[A-Za-z0-9_@.-]{1,100}$`)).optional(),
  /** heute in der Zeitzone der Person (für „überfällig“, „diese Woche“) */
  today: daySchema.optional(),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type TableQuery = z.infer<typeof tableQuery>;

export interface TaskTablePageDto {
  items: TaskDto[];
  /** Treffer insgesamt (für „weitere laden“ und die Kopfzeile) */
  total: number;
  /** Per-list totals for the same filtered state, before pagination. */
  listCounts?: { listId: string; total: number }[];
}

export const calendarQuery = z
  .object({
    from: daySchema,
    to: daySchema,
    lists: idList,
    /** P26 (Zeitachse): alle Aufgaben, deren Zeitraum (Beginn–Termin) das Fenster berührt, nicht nur der Termin */
    span: z.enum(['1']).optional(),
  })
  .refine((x) => x.from <= x.to, { message: 'Ungültiger Zeitraum' });

export interface CalendarDto {
  /** Aufgaben (auch Unteraufgaben und Erledigte) mit Termin im Zeitraum */
  items: TaskDto[];
}

/** Persönliches Kalender-Abo (ICS) für ein Projekt; die Adresse gibt es nur beim Anlegen */
export interface CalendarFeedDto {
  active: boolean;
  createdAt: string | null;
  url?: string;
}

/* ---------- P25: gespeicherte Ansichten ---------- */

/** Filter einer gespeicherten Ansicht (Tabelle). `assignee: "me"` = wer die Ansicht öffnet. */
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
    /** ADR 0227: beteiligter Kontakt bzw. „none“, optional mit Rolle */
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
  /** für alle im Projekt sichtbar (sonst nur für mich) */
  shared: boolean;
  ownerId: string;
  /** darf ich ändern/löschen (Eigentümer; geteilte auch die Projektleitung) */
  mine: boolean;
  version: number;
}

export const createViewInput = z.object({ opId: opIdSchema, name: z.string().trim().min(1).max(60), filters: viewFiltersSchema, shared: z.boolean().default(false) });
export const updateViewInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int(),
  patch: patchOf({ name: z.string().trim().min(1).max(60), filters: viewFiltersSchema, shared: z.boolean() }),
});
