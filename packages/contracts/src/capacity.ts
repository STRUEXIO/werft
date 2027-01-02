import { TASK_TITLE_MAX } from '@werft/domain';
import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- F11 (ADR 0289): capacity ---------- */

export interface TaskEffortDto {
  /** capacity planning switched on in the workspace */
  enabled: boolean;
  minutes: number | null;
  full: boolean;
  canEdit: boolean;
}
export const taskEffortInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, minutes: z.number().int().min(1).max(100000).nullable(), full: z.boolean() }).strict())();

export interface AvailabilityDto {
  /** minutes per weekday (Monday first) or null = not set */
  pattern: number[] | null;
  absences: { id: string; from: string; to: string; kind: 'full' | 'half' }[];
  /** F10 (ADR 0290): take out-of-office entries of connected calendars (Outlook) as absences */
  fromCalendar: boolean;
  /** days taken from connected calendars in the coming 8 weeks (only day and kind) */
  calendarAbsences: { day: string; kind: 'full' | 'half' }[];
  /** at least one connected calendar is switched on in the personal planning */
  calendarConnected: boolean;
}
export const workPatternInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, minutes: z.array(z.number().int().min(0).max(1440)).length(7).nullable(), fromCalendar: z.boolean().optional() }).strict())();
export const absenceInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema, from: daySchema, to: daySchema, kind: z.enum(['full', 'half']) }).strict())();

export interface CapacityItemDto {
  kind: 'task' | 'shift';
  id: string;
  projectId: string;
  projectName: string;
  /** title only where the viewer is a member of the project */
  title: string | null;
  minutes: number;
}
export interface CapacityPersonDto {
  userId: string;
  name: string;
  days: { day: string; available: number | null; planned: number }[];
  available: number | null;
  reserved?: number;
  planned: number;
  remaining: number | null;
  items: CapacityItemDto[];
}
export interface CapacityDto {
  enabled: boolean;
  /** team = whole workspace (admin or grant), self = only the own row */
  scope: 'team' | 'self' | 'led';
  escalations?: { teamId: string; name: string; count: number }[];
  ledTeams?: { id: string; name: string; until?: string }[];
  from: string;
  to: string;
  people: CapacityPersonDto[];
  open: { noDue: { id: string; title: string | null; projectName: string; minutes: number }[]; noAssignee: { id: string; title: string | null; projectName: string; minutes: number }[] };
  teams: { id: string; name: string; memberIds: string[] }[];
}
export const capacitySwitchInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, on: z.boolean() }).strict())();

export const demandInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema, projectId: uuidSchema, role: z.string().trim().min(1).max(80),
  week: daySchema, minutes: z.number().int().min(15).max(10080).multipleOf(15),
}).strict())();
export interface DemandPlansDto {
  projects: { id: string; name: string }[];
  targets: { id: string; name: string }[];
  drafts: (CapacityRequestDto & { projectId: string; teamId: string | null; teamName: string | null })[];
}

export type CapacityState = 'allocated' | 'reserved' | 'private' | 'pending' | 'approved' | 'declined' | 'alternative' | 'withdrawn';
export interface CapacityRequestDto {
  id: string;
  role: string;
  week: string;
  minutes: number;
  state: CapacityState;
  alternative: string | null;
  converted: number;
  transfer?: { name: string; days: Record<string, number> };
  bookedUser?: string;
  revision: number;
}
export const capacityActionInput = /* @__PURE__ */ (() => {
  const base = z.object({ opId: opIdSchema, id: uuidSchema, revision: z.number().int().nonnegative() });
  return z.union([
    base.extend({ action: z.literal('send'), teamId: uuidSchema }).strict(),
    base.extend({ action: z.literal('suggest'), week: daySchema }).strict(),
    base.extend({ action: z.literal('reserve'), allowTasks: z.boolean().optional(), personId: z.string().min(1).max(256) }).strict(),
    base.extend({ action: z.enum(['release', 'approve', 'decline', 'accept', 'withdraw']) }).strict(),
  ]);
})();

export const capacityForecastInput = /* @__PURE__ */ (() => z.object({
  projectId: uuidSchema, personId: z.string().min(1).max(256).nullable(),
  week: daySchema, minutes: z.number().int().min(15).max(10080).multipleOf(15),
  weeks: z.union([z.literal(1), z.literal(4), z.literal(13)]),
}).strict())();

export interface CapacityForecastDto {
  alternatives: { week: string; estimate: { low: number; high: number; basis: 'standard' | 'personal' | 'mixed' } | null }[];
}

export const capacityTaskInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema, id: uuidSchema, revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(TASK_TITLE_MAX), day: daySchema,
  minutes: z.number().int().min(1).max(1440),
}).strict())();
