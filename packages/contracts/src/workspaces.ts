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
  /** Eigene Rolle der anfragenden Person (null = Instanz-Admin ohne Mitgliedschaft) */
  role: z.infer<typeof workspaceRoleSchema> | null;
  createdAt: string;
  /** ADR 0102: Zeitzone der Arbeitsgruppe (Vorgabe für Termine) und Feiertagskalender für Werktage */
  timeZone: string;
  holidays: HolidayRegion;
  /** ADR 0215: Vorgabe „Im Verlauf antworten“ bei Aufgaben aus Kommentaren (null = von der Instanz übernehmen) */
  commentTaskReply: boolean | null;
  /** Vorgabe der Instanz (zur Anzeige von „Übernehmen“; null = Werft-Standard: aus) */
  instanceCommentTaskReply: boolean | null;
  /** ADR 0345: Branche der Arbeitsgruppe – der Vorlagenkatalog öffnet dort (null = alle) */
  industry: BlueprintIndustry | null;
}

/** gültige IANA-Zone (vom Laufzeitsystem geprüft) */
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
  /** Erste Administration des neuen Workspaces (Standard: die anlegende Person) */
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
  /** Bestehende API-Aufrufer behalten den Mailversand; die Oberfläche erzeugt zuerst nur den Link. */
  sendEmail: z.boolean().optional(),
});
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;

/** Öffentliche Ansicht einer Einladung (über den Token, ohne Anmeldung) */
export interface InvitationPreviewDto {
  workspaceName: string;
  email: string;
  invitedByName: string | null;
  expiresAt: string;
  /** Gibt es für die Adresse schon ein Konto? Dann anmelden statt registrieren. */
  accountExists: boolean;
  /** Gast-Einladung (P15): Projekte, in die eingeladen wird */
  guestProjects?: string[];
}

export const acceptInvitationInput = z.object({
  /** Nur nötig, wenn noch kein Konto existiert */
  name: nameSchema.optional(),
  password: z.string().min(10).max(200).optional(),
});

/* ---------- P10: Notfallzugriff ---------- */

/** Alle Projekte eines Workspaces – nur Namen und Leitung, ohne Inhalte (Sicht der Workspace-Administration) */
export interface AdminProjectDto {
  id: string;
  name: string;
  color: string | null;
  archived: boolean;
  members: number;
  leads: string[];
  /** Bin ich selbst Mitglied? */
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

/** Begründung ist Pflicht – sie steht im Protokoll, im Projektverlauf und in der Benachrichtigung der Leitung */
export const emergencyAccessInput = z.object({ opId: opIdSchema, reason: z.string().trim().min(10, 'Bitte kurz begründen (mindestens 10 Zeichen).').max(500) });

/* Arbeitsgruppen-Lebenszyklus: Vorschau und ausdrückliche Bestätigung (0.180). */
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
