import { z } from 'zod';
import { colorSchema, daySchema } from './projects.js';
import { nameSchema, opIdSchema } from './common.js';

/**
 * Templates and “like last year” (P17, ADR 0020): duplicate a project and choose what comes along; dates shift
 * relative to the new first date.
 */
export const duplicateIncludeSchema = z.object({
  tasks: z.boolean().default(true),
  /** Completed: reopen (standard) or omit */
  done: z.enum(['reopen', 'skip']).default('reopen'),
  checklists: z.boolean().default(true),
  assignees: z.boolean().default(false),
  members: z.boolean().default(false),
  areas: z.boolean().default(true),
  files: z.boolean().default(true),
  pages: z.boolean().default(true),
  /** ADR 0093: Budget positions (plan), resources, goals, risks – without bookings, assignments, times, people */
  structure: z.boolean().default(true),
});
export type DuplicateInclude = z.infer<typeof duplicateIncludeSchema>;

export const duplicateProjectInput = z.object({
  opId: opIdSchema,
  name: nameSchema,
  color: colorSchema.nullable().optional(),
  /** Offer the new project as a template */
  template: z.boolean().default(false),
  include: duplicateIncludeSchema.default(duplicateIncludeSchema.parse({})),
  /** new first date; zero = dates unchanged */
  shiftTo: daySchema.nullable().default(null),
  /** ADR 0093: Create next edition of the same series */
  series: z.boolean().default(false),
});
export type DuplicateProjectInput = z.infer<typeof duplicateProjectInput>;

/** Preview for the dialogue: what there is (as far as visible) and the first date so far */
export interface DuplicateInfoDto {
  name: string;
  /** Early start/date of open (or all) tasks */
  anchor: string | null;
  counts: { lists: number; tasks: number; done: number; areas: number; folders: number; files: number; omittedCloudLinks: number; pages: number; members: number; budgetLines: number; resources: number; goals: number; risks: number };
  /** ADR 0093: Number that would receive a new edition of the series (source without series = edition 1, new = 2) */
  nextEdition: number;
  /** Source is already part of a series */
  inSeries: boolean;
  /** Member of the project: all options; otherwise (template) without persons */
  member: boolean;
}

export interface TemplateDto {
  id: string;
  name: string;
  color: string | null;
  /** self-member (template also open/edit) */
  member: boolean;
  /** ADR 0104: published version (unchangeable) – number and date; zero = older, living template */
  release: { version: number; publishedAt: string } | null;
  /** Member of the draft (edit and re-publish there) */
  draftId: string | null;
}
