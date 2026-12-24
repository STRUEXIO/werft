import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';

/* ---------- F10 (ADR 0293): Jira ---------- */

export interface JiraConfigDto {
  configured: boolean;
  baseUrl: string | null;
  auth: 'basic' | 'bearer' | null;
  email: string | null;
  hasToken: boolean;
  setAt: string | null;
  /** Jira Cloud (*.atlassian.net, API v3) or Data Center/Server (API v2) */
  kind: 'cloud' | 'server' | null;
}
export const jiraConfigInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      baseUrl: z.string().trim().url().max(300),
      /** basic = e-mail + API token (Cloud); bearer = personal access token (Data Center) */
      auth: z.enum(['basic', 'bearer']),
      email: z.string().trim().email().max(200).nullable().optional(),
      token: z.string().trim().min(8).max(1000).nullable().optional(),
    })
    .strict())();

export interface JiraLinkDto {
  key: string;
  summary: string | null;
  status: string | null;
  category: 'new' | 'indeterminate' | 'done' | null;
  url: string;
  fetchedAt: string | null;
  /** the last refresh failed – values are from fetchedAt */
  stale: boolean;
}
export interface TaskJiraDto {
  enabled: boolean;
  canEdit: boolean;
  items: JiraLinkDto[];
}
export const jiraLinkInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, key: z.string().trim().min(2).max(300) }).strict())();

export interface JiraImportPreviewDto {
  project: { key: string; name: string };
  total: number;
  /** issues beyond the import limit are not imported */
  limit: number;
  statuses: { name: string; category: 'new' | 'indeterminate' | 'done'; count: number }[];
  labels: number;
  people: { key: string; name: string; email: string | null; count: number; suggestedUserId: string | null }[];
}
export const jiraImportInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      projectKey: z.string().trim().regex(/^[A-Z][A-Z0-9_]{0,19}$/i, 'Bitte den Schlüssel des Jira-Projekts angeben (z. B. WEB).'),
      includeDone: z.boolean().default(false),
      listId: uuidSchema.optional(),
      memberMap: z.record(z.string().min(1).max(64), uuidSchema.nullable()).default({}),
    })
    .strict())();
export interface JiraImportResultDto {
  tasks: number;
  linked: number;
  statuses: number;
  labels: number;
  taskIds: string[];
}
