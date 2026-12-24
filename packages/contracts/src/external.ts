import { z } from 'zod';
import type { GuestAccess, ShareKind } from '@werft/domain';
import { opIdSchema } from './common.js';

/**
 * Project Island W10: "External Accesses" - an overview of the existing permission sources (Guest Access, Guest
 * Invitations, Share Links, Calendar Subscriptions). No own rights management: each line refers to its source,
 * each action uses its rules. Never passwords or full access tokens.
 */
export const EXTERNAL_TYPES = ['guest', 'invitation', 'link', 'projectlink', 'feed', 'webhook'] as const;
export type ExternalType = (typeof EXTERNAL_TYPES)[number];
export const EXTERNAL_STATES = ['active', 'expired', 'locked', 'ended', 'open', 'revoked'] as const;
export type ExternalState = (typeof EXTERNAL_STATES)[number];

export interface ExternalAccessDto {
  /** Present only when the viewer can read the target; never exposes a public token. */
  targetId?: string | null;
  targetTitle?: string | null;
  /** Stable identifier of the source (e.g. `guest:<projekt>:<person>`) */
  id: string;
  type: ExternalType;
  state: ExternalState;
  workspace: { id: string; name: string };
  project: { id: string; name: string } | null;
  /** Person or recipient (link: “Person with this link”) */
  who: string;
  email: string | null;
  /** Scope in words: “Whole project”, “2 areas”, “Page “Execution”... */
  scope: string;
  /** View, comment, edit; link: view/edit */
  access: GuestAccess | null;
  /** Additional restrictions (“Assigned Tasks Only”, “Password”) */
  limits: string[];
  /** End of access (day) or invitation (time); zero = perpetual */
  until: string | null;
  createdAt: string | null;
  createdBy: string | null;
  /** only with reliable data; otherwise zero = “not recorded” */
  lastUsedAt: string | null;
  kind?: ShareKind;
}

export interface ExternalLockDto {
  by: string | null;
  at: string;
  reason: string;
}

export interface ExternalProjectDto {
  id: string;
  name: string;
  workspaceId: string;
  lock: ExternalLockDto | null;
}

export interface ExternalAccessListDto {
  items: ExternalAccessDto[];
  /** Projects for which the requesting person may block/manage */
  projects: ExternalProjectDto[];
  workspaces: { id: string; name: string }[];
  /** expressly uncovered paths with their administrative location */
  excluded: string[];
}

/** Preview of the emergency block: what is affected */
export interface ExternalLockPreviewDto {
  guests: number;
  invitations: number;
  links: number;
  feeds: number;
  locked: boolean;
}

export interface ExternalLockResultDto extends ExternalLockPreviewDto {
  /** Full = all parts effective; otherwise the parts that did not fold */
  complete: boolean;
  failed: string[];
}

export const externalLockInput = z.object({ opId: opIdSchema, reason: z.string().trim().min(3, 'Bitte einen Grund angeben.').max(500) });
export const externalUnlockInput = z.object({ opId: opIdSchema });
export const externalRevokeInput = z.object({ opId: opIdSchema, id: z.string().min(3).max(200) });
