import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Zeit & Nachweise (W6/G07, ADR 0085) ---------- */

/**
 * Zeitbuchung: Person, Tag, Dauer (Minuten), Aufgabe oder Projekt, Tätigkeit, Stand Entwurf/eingereicht. Der Timer ist
 * ein laufender Zustand, keine Buchung – erst Stoppen erzeugt einen Entwurf. Ein freigegebener Nachweis friert die
 * eingereichten Buchungen eines Zeitraums ein; spätere Korrekturen ändern die Auswertung, nie die Nachweisfassung.
 */
export const TIME_STATES = ['draft', 'submitted'] as const;
export type TimeState = (typeof TIME_STATES)[number];
export const TIME_MINUTES_MAX = 24 * 60;

const fields = {
  day: daySchema,
  minutes: z.number().int().min(1, 'Mindestens eine Minute').max(TIME_MINUTES_MAX, 'Höchstens 24 Stunden je Buchung'),
  taskId: uuidSchema.nullable(),
  activity: z.string().trim().max(80).nullable(),
  note: z.string().trim().max(1000).nullable(),
};
export const createTimeEntryInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  day: fields.day,
  minutes: fields.minutes,
  taskId: fields.taskId.optional(),
  activity: fields.activity.optional(),
  note: fields.note.optional(),
  state: z.enum(TIME_STATES).default('draft'),
});
/** Eingereichte Buchungen nur mit Grund korrigieren – die Änderung wird festgehalten */
export const updateTimeEntryInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ ...fields, state: z.enum(TIME_STATES) }), reason: z.string().trim().max(500).optional() });
export const timerStartInput = z.object({ opId: opIdSchema, taskId: uuidSchema.nullable().optional(), activity: z.string().trim().max(80).nullable().optional(), /** läuft schon ein Timer: ihn stoppen (Entwurf) und neu starten */ switch: z.boolean().optional() });
/** Stoppen: Dauer bestätigen oder anpassen (z. B. nach vergessenem Timer) */
export const timerStopInput = z.object({ opId: opIdSchema, minutes: fields.minutes.optional(), discard: z.boolean().optional() });
export const releaseReportInput = z.object({ opId: opIdSchema, id: uuidSchema, from: daySchema, to: daySchema, userId: z.string().min(1).max(100).nullable().optional(), note: z.string().trim().max(1000).nullable().optional() });

export interface TimeEntryDto {
  id: string;
  projectId: string;
  userId: string;
  userName: string | null;
  day: string;
  minutes: number;
  taskId: string | null;
  taskTitle: string | null;
  activity: string | null;
  note: string | null;
  state: TimeState;
  /** wie oft nach dem Einreichen korrigiert */
  corrections: number;
  version: number;
}

export interface TimerDto {
  projectId: string;
  taskId: string | null;
  taskTitle: string | null;
  activity: string | null;
  startedAt: string;
}

export interface TimeSummaryRow {
  key: string;
  label: string;
  draftMinutes: number;
  submittedMinutes: number;
}

export interface TimeReportDto {
  id: string;
  number: number;
  from: string;
  to: string;
  userId: string | null;
  userName: string | null;
  releasedBy: string | null;
  releasedAt: string;
  note: string | null;
  totalMinutes: number;
  entries: { id: string; userName: string | null; day: string; minutes: number; taskId?: string | null; taskTitle: string | null; activity: string | null; note: string | null }[];
  /** seit der Freigabe geändert/neu/gelöscht (eingereichte Buchungen im Zeitraum) – die Fassung selbst bleibt */
  changedSince: boolean;
  supersededBy: string | null;
}

export interface TimeOverviewDto {
  /** Leitung sieht alle Personen und gibt Nachweise frei; Mitglieder nur sich */
  lead: boolean;
  entries: TimeEntryDto[];
  timer: TimerDto | null;
  byPerson: TimeSummaryRow[];
  byActivity: TimeSummaryRow[];
  byTask: TimeSummaryRow[];
  reports: TimeReportDto[];
  activities: string[];
}

/* ---------- ADR 0140: Stundensätze und kontrollierte Kostenübernahme ---------- */

/** Stundensatz (Cent je Stunde) einer Person – oder als Standard für alle (`userId` null) – mit Gültigkeit */
export interface TimeRateDto {
  id: string;
  userId: string | null;
  userName: string | null;
  cents: number;
  validFrom: string;
  validTo: string | null;
  version: number;
  /** N07: überschneidet sich mit einem anderen Satz derselben Person (Altbestand) – bitte bereinigen */
  conflict: boolean;
}
export const createTimeRateInput = z.object({ opId: opIdSchema, id: uuidSchema, userId: z.string().min(1).max(64).nullable(), cents: z.number().int().min(1).max(10_000_000), validFrom: daySchema, validTo: daySchema.nullable() });
export const updateTimeRateInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), patch: patchOf({ cents: z.number().int().min(1).max(10_000_000), validFrom: daySchema, validTo: daySchema.nullable() }) });

/** Vorschau der Übernahme eines freigegebenen Nachweises als Kosten – nichts doppelt, Korrekturen als Differenz */
export interface TimeCostPlanDto {
  reportId: string;
  reportNumber: number;
  /** `reason` (0.141): neu, Minuten geändert, Tag geändert (anderer Satz) oder entfernt (Gegenbuchung) */
  rows: { userId: string | null; userName: string | null; minutes: number; cents: number; kind: 'new' | 'correction'; reason: 'new' | 'minutes' | 'day' | 'removed' | 'task' }[];
  newCents: number;
  correctionCents: number;
  totalCents: number;
  /** schon übernommen und unverändert */
  skipped: number;
  /** Personen ohne gültigen Satz am Buchungstag – erst Satz anlegen */
  missingRates: string[];
  /** N06: Buchungen, für die ein neuerer Nachweis maßgeblich ist – werden hier nicht übernommen */
  stale: number;
  /** N05: Abweichung zwischen übernommenen Zeitkosten und den daraus erzeugten Ausgaben (Altbestand, nie automatisch ausgeglichen) */
  mismatchCents: number;
  /** R146-02: Umordnungen zwischen Aufgaben (Titel aus Sicht der Leitung); Budgetsumme ändert sich nur um die Differenz */
  moves: { from: string | null; to: string | null; fromCents: number; toCents: number }[];
  /** R146-02 Altbestand: Buchungen, deren Kosten noch an einer früheren Aufgabe hängen (nur gemeldet, nie umverteilt) */
  taskMismatch: number;
  planKey: string;
}
/** 0.144: freigegebene Nachweise mit noch nicht übernommenen Kosten (Leitung) */
export interface TimeCostOpenDto {
  items: { reportId: string; reportNumber: number; totalCents: number; missingRates: number }[];
}
export const transferTimeCostsInput = z.object({ opId: opIdSchema, lineId: uuidSchema, expectedPlan: z.string().min(8).max(64) });

/* ---------- F12 (ADR 0288): across projects ---------- */

export interface TimeBillingDto {
  customer: string | null;
  costCenter: string | null;
  billable: boolean;
  /** ADR 0344: hour budget per calendar month (null = none) and warning threshold in percent */
  quotaHours: number | null;
  quotaAlert: number;
}
export const QUOTA_ALERT_DEFAULT = 80;
export const timeBillingInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  customer: z.string().trim().max(120).nullable(),
  costCenter: z.string().trim().max(60).nullable(),
  billable: z.boolean(),
  quotaHours: z.number().min(0.5, 'Mindestens eine halbe Stunde').max(10000).refine((h) => Number.isInteger(h * 4), 'In Viertelstunden').nullable().optional(),
  quotaAlert: z.number().int().min(50).max(100).optional(),
}).strict())();

/** ADR 0344: hour budget of a project for one month (leads) */
export type QuotaLevel = 'ok' | 'alert' | 'over';
export interface TimeQuotaDto {
  month: string;
  quotaMinutes: number | null;
  alert: number;
  usedMinutes: number;
  /** booked minutes by state – released = part of a current report */
  byState: { draft: number; submitted: number; released: number };
  percent: number | null;
  level: QuotaLevel | null;
  byPerson: { name: string; minutes: number }[];
  byActivity: { name: string; minutes: number }[];
}
export interface TimeQuotaRow {
  projectId: string;
  projectName: string;
  projectKey: string;
  customer: string | null;
  quotaMinutes: number;
  usedMinutes: number;
  percent: number;
  level: QuotaLevel;
}
export interface TimeQuotasDto {
  month: string;
  scope: 'workspace' | 'lead';
  items: TimeQuotaRow[];
}

/** My week: own entries across all projects */
export interface MyTimeDto {
  from: string;
  to: string;
  entries: (TimeEntryDto & { projectName: string; projectKey: string; canEdit: boolean })[];
  /** minutes per day (YYYY-MM-DD) */
  days: Record<string, number>;
  draftMinutes: number;
  submittedMinutes: number;
}
export const myTimeSubmitInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, from: daySchema, to: daySchema }).strict())();

export const TIME_REPORT_GROUPS = ['customer', 'costCenter', 'project', 'person', 'activity'] as const;
export type TimeReportGroup = (typeof TIME_REPORT_GROUPS)[number];
export interface TimeEvaluationRow {
  key: string;
  label: string;
  draftMinutes: number;
  submittedMinutes: number;
  /** submitted and part of a current (not replaced) released report */
  releasedMinutes: number;
  billableMinutes: number;
}
export interface TimeEvaluationDto {
  /** workspace = grant "evaluate times" (all projects); lead = projects the person leads */
  scope: 'workspace' | 'lead';
  from: string;
  to: string;
  group: TimeReportGroup;
  projects: number;
  rows: TimeEvaluationRow[];
  total: TimeEvaluationRow;
  customers: string[];
  costCenters: string[];
}
export interface TimeViewerDto {
  userId: string;
  name: string;
  email: string;
  grantedAt: string;
  grantedBy: string | null;
}
export const timeViewerInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema }).strict())();
