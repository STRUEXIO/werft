import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Time & Evidence (W6/G07), ADR 0085 ---------- */

/**
 * Time booking: person, day, duration (minutes), task or project, activity, status draft/submitted. Timer is an
 * ongoing condition, no booking – stopping first creates a draft. A released proof freezes the submitted
 * bookings of a period; later corrections change the evaluation, never the proof draft.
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
/** Correct submitted bookings only with reason – the change is recorded */
export const updateTimeEntryInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ ...fields, state: z.enum(TIME_STATES) }), reason: z.string().trim().max(500).optional() });
export const timerStartInput = z.object({ opId: opIdSchema, taskId: uuidSchema.nullable().optional(), activity: z.string().trim().max(80).nullable().optional(), /** is already running a timer: stop it (draft) and restart */ switch: z.boolean().optional() });
/** Stop: Confirm or adjust duration (e.g. after forgotten timer) */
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
  /** How often corrected after submission */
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
  /** since release changed/new/deleted (submitted bookings in the period) – the version itself remains */
  changedSince: boolean;
  supersededBy: string | null;
}

export interface TimeOverviewDto {
  /** Management sees all persons and releases evidence; members only themselves */
  lead: boolean;
  entries: TimeEntryDto[];
  timer: TimerDto | null;
  byPerson: TimeSummaryRow[];
  byActivity: TimeSummaryRow[];
  byTask: TimeSummaryRow[];
  reports: TimeReportDto[];
  activities: string[];
}

/* ---------- ADR 0140: Hourly rates and controlled assumption of costs ---------- */

/** Hourly rate (cents per hour) of a person – or as a standard for all (`userId` null) – with validity */
export interface TimeRateDto {
  id: string;
  userId: string | null;
  userName: string | null;
  cents: number;
  validFrom: string;
  validTo: string | null;
  version: number;
  /** N07: overlaps with another sentence of the same person (old stock) – please clean up */
  conflict: boolean;
}
export const createTimeRateInput = z.object({ opId: opIdSchema, id: uuidSchema, userId: z.string().min(1).max(64).nullable(), cents: z.number().int().min(1).max(10_000_000), validFrom: daySchema, validTo: daySchema.nullable() });
export const updateTimeRateInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), patch: patchOf({ cents: z.number().int().min(1).max(10_000_000), validFrom: daySchema, validTo: daySchema.nullable() }) });

/** Preview of the assumption of a released proof as costs – nothing double, corrections as difference */
export interface TimeCostPlanDto {
  reportId: string;
  reportNumber: number;
  /** `reason` (0.141): new, minutes changed, day changed (other sentence) or removed (counter-booking) */
  rows: { userId: string | null; userName: string | null; minutes: number; cents: number; kind: 'new' | 'correction'; reason: 'new' | 'minutes' | 'day' | 'removed' | 'task' }[];
  newCents: number;
  correctionCents: number;
  totalCents: number;
  /** already taken over and unchanged */
  skipped: number;
  /** People without a valid sentence on the booking day – create a sentence first */
  missingRates: string[];
  /** N06: Bookings for which a recent proof is relevant – are not taken over here */
  stale: number;
  /** N05: Deviation between the time costs assumed and the expenses generated therefrom (old stock, never automatically compensated) */
  mismatchCents: number;
  /** R146-02: Retasks between tasks (title from the point of view of the management); budget amount changes only by the difference */
  moves: { from: string | null; to: string | null; fromCents: number; toCents: number }[];
  /** R146-02 Old stock: bookings whose costs are still linked to a previous task (only reported, never redistributed) */
  taskMismatch: number;
  planKey: string;
}
/** 0.144: released proofs with not yet assumed costs (direction) */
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
