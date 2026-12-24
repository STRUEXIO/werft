import { z } from 'zod';
import type { GuestAccess, GuestChoice } from '@werft/domain';
import { opIdSchema, patchOf } from './common.js';
import { guestAccessSchema, linkToolsSchema } from './guests.js';
import { uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/**
 * Approval 0.58 N01: whole project by link (ADR 0055). If you open the link, you enter a display name and get a
 * light link guest account (without email, without password) that is linked to this link and works like a
 * project guest with "whole project" - with the same rights check. No workspace access, no other projects.
 */
const passwordSchema = z.string().min(4, 'Mindestens 4 Zeichen').max(200);

export const createProjectLinkInput = z.object({
  opId: opIdSchema,
  label: z.string().trim().max(80).default(''),
  access: guestAccessSchema,
  /** last valid day (inclusive); zero = without expiration */
  expiresOn: daySchema.nullable().default(null),
  password: passwordSchema.nullable().default(null),
  /** ADR 0235: whole project (determination) or only these areas including sub-areas */
  wholeProject: z.boolean().default(true),
  areaIds: z.array(uuidSchema).max(20).default([]),
  /** ADR 0235: shared tools – zero = all, empty = only tasks */
  tools: linkToolsSchema.default(null),
}).refine((x) => x.wholeProject || x.areaIds.length > 0, { message: 'Bitte das ganze Projekt oder mindestens einen Bereich wählen.', path: ['areaIds'] });
export type CreateProjectLinkInput = z.infer<typeof createProjectLinkInput>;

export const updateProjectLinkInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive(),
  patch: patchOf({ label: z.string().trim().max(80), access: guestAccessSchema, expiresOn: daySchema.nullable(), password: passwordSchema.nullable(), wholeProject: z.boolean(), areaIds: z.array(uuidSchema).max(20), tools: linkToolsSchema }),
});
export type UpdateProjectLinkInput = z.infer<typeof updateProjectLinkInput>;

export interface ProjectLinkGuestDto {
  userId: string;
  /** self-reported */
  name: string;
  /** false = resting (lock, expiration) */
  active: boolean;
  joinedAt: string;
}

export interface ProjectLinkDto {
  id: string;
  label: string;
  access: GuestAccess;
  /** ADR 0235: Scope – whole project or areas; tools (zero = all) */
  wholeProject: boolean;
  areaIds: string[];
  tools: GuestChoice[] | null;
  /** only for project management (for re-copying); zero after revocation */
  url: string | null;
  expiresOn: string | null;
  expired: boolean;
  hasPassword: boolean;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  guests: ProjectLinkGuestDto[];
  version: number;
}

/** Public View Before Joining – Only the Necessary */
export interface PublicProjectLinkDto {
  project: string;
  brand?: import('./administration.js').PublicBrandDto;
  label: string;
  access: GuestAccess;
  expiresOn: string | null;
  hasPassword: boolean;
  /** Tools connected (names for the summary) */
  tools: string[];
  /** already registered: as a link guest of this link (further) or with an account (note) */
  signedIn: null | { name: string; linkGuest: boolean; member: boolean; projectId: string | null };
}

export const joinProjectLinkInput = z.object({
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(40),
  password: z.string().max(200).optional(),
});

export interface JoinProjectLinkResultDto {
  projectId: string;
  workspaceId: string;
}
