import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- ADR 0357: plans – seating, room and site plans drawn on a background ---------- */

export const PLAN_KINDS = ['round', 'rect', 'row', 'area', 'stage', 'marker', 'text', 'wall'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PLAN_COLORS = ['neutral', 'blue', 'green', 'amber', 'red', 'violet'] as const;
export type PlanColor = (typeof PLAN_COLORS)[number];
export const PLAN_ELEMENTS_MAX = 500;
/** plan units: the longer side of a plan is at most this long */
export const PLAN_SIZE_MAX = 4000;

const num = (min: number, max: number) => z.number().finite().min(min).max(max);
/** One thing on the plan. x/y is its centre, w/h its size before rotation (degrees, clockwise). */
export const planElementSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  kind: z.enum(PLAN_KINDS),
  x: num(-PLAN_SIZE_MAX, 2 * PLAN_SIZE_MAX),
  y: num(-PLAN_SIZE_MAX, 2 * PLAN_SIZE_MAX),
  w: num(2, PLAN_SIZE_MAX),
  h: num(2, PLAN_SIZE_MAX),
  rot: num(-360, 360).default(0),
  label: z.string().trim().max(80).default(''),
  /** seats around a table or in a row */
  seats: z.number().int().min(0).max(60).default(0),
  color: z.enum(PLAN_COLORS).default('neutral'),
  /** who is responsible or sits there (free text, e.g. a provider or a group) */
  who: z.string().trim().max(120).default(''),
  note: z.string().trim().max(500).default(''),
  /** ADR 0357 part 2: table of the event's guest list (name, seats and who sits there come from there) */
  tableId: z.string().min(1).max(40).optional(),
});
export type PlanElement = z.infer<typeof planElementSchema>;

const elements = z.array(planElementSchema).max(PLAN_ELEMENTS_MAX, `Höchstens ${PLAN_ELEMENTS_MAX} Elemente je Plan.`);
const title = z.string().trim().min(1, 'Bitte einen Titel angeben').max(200);
const size = z.number().int().min(200).max(PLAN_SIZE_MAX);

export const createPlanInput = z.object({
  opId: opIdSchema,
  id: uuidSchema.optional(),
  title,
  areaId: uuidSchema.nullable().optional(),
  eventId: uuidSchema.nullable().optional(),
  width: size.default(1200),
  height: size.default(800),
  grid: z.boolean().default(true),
  elements: elements.default([]),
});
export const updatePlanInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ title, eventId: uuidSchema.nullable(), width: size, height: size, grid: z.boolean(), notes: z.string().trim().max(5000), elements }),
});
export const copyPlanInput = z.object({ opId: opIdSchema, id: uuidSchema.optional(), title: title.optional() });
export const removePlanInput = z.object({ opId: opIdSchema });

export interface PlanDto {
  id: string;
  projectId: string;
  areaId: string | null;
  eventId: string | null;
  title: string;
  width: number;
  height: number;
  grid: boolean;
  notes: string;
  elements: PlanElement[];
  /** URL of the background picture (null without one) */
  backgroundUrl: string | null;
  /** ADR 0357 part 2: tables of the event's guest list with occupancy – numbers only, no names */
  seating: PlanSeatingDto | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** A guest-list table as the plan sees it: occupancy and choices, never names */
export interface PlanTableDto {
  id: string;
  name: string;
  seats: number;
  shape: 'round' | 'long';
  taken: number;
  /** choice (e.g. menu) → number of persons at this table */
  choices: Record<string, number>;
}
export interface PlanSeatingDto {
  choiceLabel: string;
  tables: PlanTableDto[];
  /** confirmed persons without a table */
  unseated: number;
}

/** What a share link shows: the plan without project details */
export interface SharedPlanDto {
  title: string;
  width: number;
  height: number;
  grid: boolean;
  notes: string;
  elements: PlanElement[];
  backgroundUrl: string | null;
  seating: PlanSeatingDto | null;
  pdfUrl: string;
  updatedAt: string;
}
