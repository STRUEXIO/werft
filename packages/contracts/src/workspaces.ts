import { z } from 'zod';
import { HOLIDAY_REGIONS, MEMBER_ROLES, SLUG_PATTERN, WORKSPACE_ROLES, type HolidayRegion } from '@werft/domain';
import { emailSchema, nameSchema, opIdSchema, patchOf } from './common.js';
import { BLUEPRINT_INDUSTRIES, type BlueprintIndustry } from './blueprints.js';

export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);

export interface WorkspaceDto {
  id: string;
  name: string;
  slug: string;
  version: number;
  /** Own role of the requesting person (zero = instance admin without membership) */
  role: z.infer<typeof workspaceRoleSchema> | null;
  createdAt: string;
  /** ADR 0102: Workspace time zone (dates) and calendar of holidays for workdays */
  timeZone: string;
  holidays: HolidayRegion;
  /** ADR 0215: Defined “Respond in the course” for tasks from comments (zero = take over from the instance) */
  commentTaskReply: boolean | null;
  /** Entity specification (to indicate ‘take over’; zero = Werft standard: off) */
  instanceCommentTaskReply: boolean | null;
  /** ADR 0345: Industry of the workspace – the template catalogue opens there (zero = all) */
  industry: BlueprintIndustry | null;
}

/** valid IANA zone (checked by the runtime system) */
export const timeZoneSchema = z.string().min(1).max(64).refine((z) => {
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: z });
    return true;
  } catch {
    return false;
  }
}, 'Unbekannte Zeitzone');

export const createWorkspaceInput = z.object({
  opId: opIdSchema,
  name: nameSchema,
  slug: z.string().regex(SLUG_PATTERN).optional(),
  /** First administration of the new workspace (standard: the person creating it) */
  adminEmail: z.email().trim().toLowerCase().optional(),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInput>;

export const updateWorkspaceInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ name: nameSchema, timeZone: timeZoneSchema, holidays: z.enum(HOLIDAY_REGIONS), commentTaskReply: z.boolean().nullable(), industry: z.enum(BLUEPRINT_INDUSTRIES).nullable() }),
});
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceInput>;

export interface MemberDto {
  userId: string;
  name: string;
  email: string;
  role: z.infer<typeof workspaceRoleSchema>;
  suspended: boolean;
  version: number;
  joinedAt: string;
}

export const updateMemberInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ role: z.enum(MEMBER_ROLES), suspended: z.boolean() }),
});
export type UpdateMemberInput = z.infer<typeof updateMemberInput>;

export interface InvitationDto {
  id: string;
  email: string;
  role: z.infer<typeof workspaceRoleSchema>;
  invitedBy: string | null;
  expiresAt: string;
  createdAt: string;
}

export const createInvitationInput = z.object({
  opId: opIdSchema,
  email: emailSchema,
  role: z.enum(MEMBER_ROLES).default('member'),
  /** Existing API callers keep the mailing; the interface creates only the link first. */
  sendEmail: z.boolean().optional(),
  projectId: z.string().uuid().optional(),
});
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;

/** Public view of an invitation (via the token, without registration) */
export interface InvitationPreviewDto {
  workspaceName: string;
  email: string;
  invitedByName: string | null;
  expiresAt: string;
  /** Is there an account for the address? Then sign in instead of registering. */
  accountExists: boolean;
  /** Guest Invitation (P15): Projects to which you are invited */
  guestProjects?: string[];
}

export const acceptInvitationInput = z.object({
  /** Only necessary if there is no account yet */
  name: nameSchema.optional(),
  password: z.string().min(10).max(200).optional(),
});

/* ---------- P10 Emergency access ---------- */

/** All projects of a workspace – only name and management, without content (view of the workspace administration) */
export interface AdminProjectDto {
  id: string;
  name: string;
  color: string | null;
  archived: boolean;
  members: number;
  leads: string[];
  /** Am I a member myself? */
  joined: boolean;
}

export interface EmergencyAccessDto {
  id: string;
  projectId: string;
  projectName: string;
  userId: string | null;
  userName: string;
  reason: string;
  createdAt: string;
}

/** Justification is mandatory – it is in the protocol, in the course of the project and in the notification of the management */
export const emergencyAccessInput = z.object({ opId: opIdSchema, reason: z.string().trim().min(10, 'Bitte kurz begründen (mindestens 10 Zeichen).').max(500) });

/* Workspace Life Cycle: Preview and explicit confirmation (0.180). */
export interface WorkspaceDeletePreviewDto {
  name: string; fingerprint: string;
  projects: { id: string; name: string; archived: boolean; trashed: boolean; canMove: boolean }[];
  counts: Record<string, number>;
}
export interface ProjectWorkspacePreviewDto {
  projectId: string; name: string; sourceId: string; targetId: string; targetName: string;
  fingerprint: string; blockers: string[]; members: number;
}
export const projectWorkspaceInput = z.object({
  opId: opIdSchema, sourceId: z.string().uuid(), targetId: z.string().uuid(), fingerprint: z.string().length(64),
});
export const deleteWorkspaceInput = z.object({
  opId: opIdSchema, fingerprint: z.string().length(64), confirmName: z.string().min(1).max(120), confirmDelete: z.literal(true),
});
