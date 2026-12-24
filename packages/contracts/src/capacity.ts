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
  planned: number;
  remaining: number | null;
  items: CapacityItemDto[];
}
export interface CapacityDto {
  enabled: boolean;
  /** team = whole workspace (admin or grant), self = only the own row */
  scope: 'team' | 'self';
  from: string;
  to: string;
  people: CapacityPersonDto[];
  open: { noDue: { id: string; title: string | null; projectName: string; minutes: number }[]; noAssignee: { id: string; title: string | null; projectName: string; minutes: number }[] };
  teams: { id: string; name: string; memberIds: string[] }[];
}
export const capacitySwitchInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, on: z.boolean() }).strict())();
