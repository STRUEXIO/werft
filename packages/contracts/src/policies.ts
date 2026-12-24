import { z } from 'zod';
import { opIdSchema } from './common.js';

/* ---------- F7, ADR 0282: policies and delegated administration ---------- */

/**
 * Policies switch outward-facing features off – for the whole instance (instance administration) or for one workspace
 * (workspace admins or the console). A workspace can only be stricter than the instance. `false` = off; missing = on.
 */
export const POLICY_KEYS = ['guests', 'shareLinks', 'projectLinks', 'calendarFeeds', 'apiTokens', 'webhooks', 'ai', 'externalStorage', 'caldav'] as const;
export type PolicyKey = (typeof POLICY_KEYS)[number];
export type Policies = Partial<Record<PolicyKey, boolean>>;
export const policiesSchema = z.object(Object.fromEntries(POLICY_KEYS.map((k) => [k, z.boolean().optional()])) as Record<PolicyKey, z.ZodOptional<z.ZodBoolean>>).strict();

export const instancePoliciesInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), policies: policiesSchema }).strict();
export const workspacePoliciesInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), policies: policiesSchema }).strict();

export interface PoliciesDto {
  version: number;
  /** instance values (all keys) */
  instance: Record<PolicyKey, boolean>;
  /** workspace values (all keys; only when asked for a workspace) */
  workspace?: Record<PolicyKey, boolean>;
  /** what applies (instance AND workspace) */
  effective: Record<PolicyKey, boolean>;
}

/** Delegated administration: parts of the instance administration without full instance rights */
export const ADMIN_SCOPES = ['users', 'audit', 'workspaces'] as const;
export type AdminScope = (typeof ADMIN_SCOPES)[number];

/** Console: one row per workspace – metadata only, never content */
export interface WorkspaceOverviewDto {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  archivedAt: string | null;
  members: number;
  suspended: number;
  guests: number;
  admins: { id: string; name: string; email: string }[];
  projects: number;
  storageBytes: number;
  lastActivity: string | null;
  external: { shareLinks: number; projectLinks: number; calendarFeeds: number; webhooks: number };
  policies: Record<PolicyKey, boolean>;
  policiesVersion: number;
}
