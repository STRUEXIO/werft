import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';

/* ---------- SCIM 2.0 provisioning per workspace (F5, ADR 0278) ---------- */

/**
 * SCIM access of a workspace: the identity provider (Entra ID, Okta, Keycloak, Google, JumpCloud) creates, suspends,
 * reactivates and removes members. Acts with the rights of the admin who created it – re-checked on every request.
 * The secret exists exactly once in the create answer; only its checksum is stored.
 */
export const createScimTokenInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  groups: z.boolean().optional(),
  name: z.string().trim().min(1, 'Bitte benennen, wofür der Zugang ist').max(80),
});

export interface ScimTokenDto {
  id: string;
  name: string;
  groups: boolean;
  /** first characters for recognition (`wscim_ab12…`) */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ScimTokenCreatedDto {
  token: ScimTokenDto;
  /** only in this answer – never retrievable again */
  secret: string | null;
  /** SCIM base URL to enter at the identity provider */
  baseUrl: string;
}
