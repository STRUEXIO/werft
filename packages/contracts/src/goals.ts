import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Objectives & Risks (W6/G11 Register), ADR 0084 ---------- */

/**
 * Goals track a metric, baseline, target and date. Completing linked tasks does not mark a goal as achieved. A
 * person explicitly sets progress. Risks record a cause, potential event, impact, three-level assessment, owner
 * and next review.
 */
export const GOAL_STATES = ['open', 'achieved', 'missed', 'dropped'] as const;
export type GoalState = (typeof GOAL_STATES)[number];
export const RISK_STATES = ['open', 'watching', 'closed'] as const;
export type RiskState = (typeof RISK_STATES)[number];
/** 1 low · 2 medium · 3 high – the same understandable scale throughout the project */
export const riskLevel = z.number().int().min(1).max(3);

const num = z.number().finite().min(-1e12).max(1e12);
const goalFields = {
  title: z.string().trim().min(1, 'Bitte das Ziel benennen').max(300),
  criterion: z.string().trim().max(1000).nullable(),
  unit: z.string().trim().max(40).nullable(),
  baseline: num.nullable(),
  target: num.nullable(),
  dueDate: daySchema.nullable(),
  ownerId: z.string().min(1).max(100).nullable(),
  note: z.string().trim().max(5000).nullable(),
  /** ADR 0091: visible to guests in the status report */
  shared: z.boolean(),
};
export const createGoalInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: goalFields.title,
  criterion: goalFields.criterion.optional(),
  unit: goalFields.unit.optional(),
  baseline: goalFields.baseline.optional(),
  target: goalFields.target.optional(),
  dueDate: goalFields.dueDate.optional(),
  ownerId: goalFields.ownerId.optional(),
  note: goalFields.note.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateGoalInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ ...goalFields, state: z.enum(GOAL_STATES) }),
  /** Justification for setting the stand (reached/missed/rejected) */
  reason: z.string().trim().max(1000).optional(),
});
export const addMeasurementInput = z.object({ opId: opIdSchema, id: uuidSchema, value: num, date: daySchema, note: z.string().trim().max(1000).nullable().optional() });

const riskFields = {
  title: z.string().trim().min(1, 'Bitte das Risiko benennen').max(300),
  cause: z.string().trim().max(2000).nullable(),
  event: z.string().trim().max(2000).nullable(),
  impact: z.string().trim().max(2000).nullable(),
  ownerId: z.string().min(1).max(100).nullable(),
  nextReview: daySchema.nullable(),
  shared: z.boolean(),
};
export const createRiskInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: riskFields.title,
  cause: riskFields.cause.optional(),
  event: riskFields.event.optional(),
  impact: riskFields.impact.optional(),
  probability: riskLevel,
  severity: riskLevel,
  ownerId: riskFields.ownerId.optional(),
  nextReview: riskFields.nextReview.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateRiskInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(riskFields) });
/** Examination: new assessment and/or status – always an entry in the history */
export const reviewRiskInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  probability: riskLevel,
  severity: riskLevel,
  state: z.enum(RISK_STATES),
  nextReview: daySchema.nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
/** Measure: task with origin (linked) */
export const measureInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional() });

export interface MeasurementDto {
  id: string;
  value: number;
  date: string;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface GoalDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  criterion: string | null;
  unit: string | null;
  baseline: number | null;
  target: number | null;
  dueDate: string | null;
  ownerId: string | null;
  note: string | null;
  state: GoalState;
  stateReason: string | null;
  shared: boolean;
  /** Last measured value (by date) */
  current: MeasurementDto | null;
  measurements: MeasurementDto[];
  /** linked measures (tasks): completed / total – says nothing about achieving the goals */
  measures: { done: number; total: number };
  version: number;
}

export interface RiskReviewDto {
  id: string;
  probability: number;
  severity: number;
  state: RiskState;
  nextReview: string | null;
  note: string | null;
  reviewedBy: string | null;
  reviewedAt: string;
}

export interface RiskDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  cause: string | null;
  event: string | null;
  impact: string | null;
  probability: number;
  severity: number;
  state: RiskState;
  ownerId: string | null;
  nextReview: string | null;
  shared: boolean;
  /** Next Exam is in the past (and not closed) */
  reviewDue: boolean;
  reviews: RiskReviewDto[];
  measures: { done: number; total: number };
  version: number;
}

export interface GoalsDto {
  canEdit: boolean;
  goals: GoalDto[];
  risks: RiskDto[];
}
