import { z } from 'zod';
import { DAY_PATTERN, GUEST_ACCESS, GUEST_CHOICES, isPlausibleDay, LINK_CHOICES, MEMBER_TOOLS, type GuestAccess, type GuestChoice } from '@werft/domain';
import { emailSchema, opIdSchema, patchOf, uuidSchema } from './common.js';

/**
 * Guests (P15, ADR 0018): invited to an entire project or individual areas (including sub-areas), with one
 * level Viewing / Commenting / Editing. Managed by the project management.
 */
export const guestAccessSchema = z.enum(GUEST_ACCESS);

export interface GuestDto {
  userId: string;
  name: string;
  email: string;
  access: GuestAccess;
  /** entire project (incl. “general” and chat) – otherwise only `areaIds` */
  wholeProject: boolean;
  areaIds: string[];
  /** P21: individual tasks (even outside the areas, never “only for the team”) */
  tasks: { id: string; title: string }[];
  /** P21/ADR 0063: within the release only own tasks (assigned, expressly released) */
  onlyAssigned: boolean;
  /** ADR 0063: for "only own tasks" also self-created */
  ownCreated: boolean;
  /** ADR 0063: Material of the areas (files, notes, conversations) visible – from = only tasks including attachments */
  material: boolean;
  /** ADR 0235: shared tools (zero = all guests are allowed to see); tasks are always included */
  tools: GuestChoice[] | null;
  /** W09: valid until this day (zero = permanent) – the server terminates access thereafter */
  until: string | null;
  version: number;
}

/** W10: Guest access at rest – expired or stopped by emergency block */
export interface HeldGuestDto {
  userId: string;
  name: string;
  email: string;
  reason: 'expired' | 'lock' | 'links';
  access: GuestAccess;
  wholeProject: boolean;
  until: string | null;
  heldAt: string;
}

export interface GuestInvitationDto {
  id: string;
  email: string;
  access: GuestAccess;
  wholeProject: boolean;
  areaIds: string[];
  taskIds: string[];
  onlyAssigned: boolean;
  ownCreated: boolean;
  material: boolean;
  tools: GuestChoice[] | null;
  until: string | null;
  expiresAt: string;
}

export interface GuestsDto {
  guests: GuestDto[];
  invitations: GuestInvitationDto[];
  /** W10: Expired or blocked accesses (extend/reopen) */
  held: HeldGuestDto[];
}

/** Result: existing guests of the workspace are immediately added, everyone else gets an invitation */
export interface InviteGuestResultDto {
  guest?: GuestDto;
  invitation?: GuestInvitationDto;
  /** only in the first response (as with Workspace invitations) */
  acceptUrl?: string;
}

/** ADR 0235/0237: Selection of tools for guests – zero = all usual; empty = only tasks; data tools explicit */
export const guestToolsSchema = z.array(z.enum(GUEST_CHOICES)).max(GUEST_CHOICES.length).nullable();
/** ADR 0237: Project links – without people and entrance */
export const linkToolsSchema = z.array(z.enum(LINK_CHOICES, { message: 'Personen und Eingang lassen sich nicht über einen Projektlink teilen.' })).max(LINK_CHOICES.length).nullable();

export const guestUntilSchema = z.string().regex(DAY_PATTERN).refine(isPlausibleDay, 'Ungültiges Datum').nullable();
const scope = { wholeProject: z.boolean(), areaIds: z.array(uuidSchema).max(20), taskIds: z.array(uuidSchema).max(100), onlyAssigned: z.boolean(), ownCreated: z.boolean(), material: z.boolean() };
const SCOPE_MESSAGE = 'Bitte das ganze Projekt, mindestens einen Bereich oder eine Aufgabe freigeben.';

export const inviteGuestInput = z
  .object({
    opId: opIdSchema,
    email: emailSchema,
    access: guestAccessSchema,
    wholeProject: scope.wholeProject,
    areaIds: scope.areaIds.default([]),
    taskIds: scope.taskIds.default([]),
    onlyAssigned: scope.onlyAssigned.default(false),
    ownCreated: scope.ownCreated.default(false),
    material: scope.material.default(true),
    tools: guestToolsSchema.default(null),
    until: guestUntilSchema.default(null),
  })
  .refine((x) => x.wholeProject || x.areaIds.length > 0 || x.taskIds.length > 0, { message: SCOPE_MESSAGE, path: ['areaIds'] });

export const updateGuestInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ access: guestAccessSchema, wholeProject: scope.wholeProject, areaIds: scope.areaIds, taskIds: scope.taskIds, onlyAssigned: scope.onlyAssigned, ownCreated: scope.ownCreated, material: scope.material, tools: guestToolsSchema, until: guestUntilSchema }),
});

/**
 * ADR 0063 (G17): Member access profile – level and scope as for guests. Without profile (zero) a member works
 * as before (editing, all tasks of his areas, material visible).
 */
/** Check 0.111 F02 (ADR 0113): `intake` – processes in the input: all visible or only assigned to me (misses = all) */
export const INTAKE_SCOPES = ['all', 'assigned'] as const;
/** ADR 0236: `tools` – tools released (missing/zero = all); tasks always */
export const memberProfileSchema = z.object({ access: guestAccessSchema, onlyAssigned: z.boolean(), ownCreated: z.boolean(), material: z.boolean(), intake: z.enum(INTAKE_SCOPES).optional(), tools: z.array(z.enum(MEMBER_TOOLS)).max(MEMBER_TOOLS.length).nullable().optional() });
export type MemberProfile = z.infer<typeof memberProfileSchema>;

/** W10: Extended access or reopen dormant access (new end or indefinite) */
export const restoreGuestInput = z.object({ opId: opIdSchema, until: guestUntilSchema });

/** P21: Share a task for an existing guest or withdraw the release (from the task details) */
export const grantTaskInput = z.object({ opId: opIdSchema, on: z.boolean() });

/** P21: who is no longer in the project – name as a snapshot (comments, contributions, progress) */
export interface FormerMemberDto {
  userId: string;
  name: string;
  guest: boolean;
}
