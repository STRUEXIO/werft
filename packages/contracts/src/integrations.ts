import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Integrations: API accesses and webhooks (G12), ADR 0095 ---------- */

/**
 * Personal API access: acts as the person (same rights, same view), only reading or reading and writing, with
 * expiration. The secret is available exactly once when you create it; only the checksum is stored. Account
 * management, accesses, webhooks and administration are never accessible via API access.
 */
export const API_TOKEN_SCOPES = ['read', 'write'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const createApiTokenInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  name: z.string().trim().min(1, 'Bitte benennen, wofür der Zugang ist').max(80),
  scope: z.enum(API_TOKEN_SCOPES),
  /** Days to expiry; zero = perpetual */
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).nullable(),
});

export interface ApiTokenDto {
  id: string;
  name: string;
  /** First signs of recognition ()`werft_ab12…` */
  prefix: string;
  scope: ApiTokenScope;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface ApiTokenCreatedDto {
  token: ApiTokenDto;
  /** only in this answer – never retrievable afterwards */
  secret: string | null;
}

/**
 * Webhook per project (project management): only reports to the outside that Something has changed (type,
 * identifier, time) - never content. If you want to know more, ask with an API access and its
 * rightsHMAC-SHA256, delivered one after the other, repeated in the event of errors; stopped after 24 h of
 * errors.
 */
export const WEBHOOK_GROUPS = ['tasks', 'files', 'pages', 'events', 'intake', 'approvals'] as const;
export type WebhookGroup = (typeof WEBHOOK_GROUPS)[number];

const webhookUrl = z
  .string()
  .trim()
  .max(500)
  .url('Bitte eine vollständige Adresse angeben (https://…)')
  .refine((u) => /^https?:\/\//i.test(u), 'Nur http(s)-Adressen');
const groups = z.array(z.enum(WEBHOOK_GROUPS)).min(1, 'Mindestens eine Art wählen').max(WEBHOOK_GROUPS.length);

/**
 * F10 (ADR 0290): format of a delivery – `werft` (signed JSON, only kind and id) or `teams` (a message card in a
 * Microsoft Teams channel via a Teams workflow, with title, person and link; only tasks, events and approvals).
 */
export const WEBHOOK_FORMATS = ['werft', 'teams', 'gchat', 'slack'] as const;
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];
export const TEAMS_GROUPS = ['tasks', 'events', 'approvals'] as const satisfies readonly WebhookGroup[];

export const createWebhookInput = z.object({ opId: opIdSchema, id: uuidSchema, url: webhookUrl, groups, format: z.enum(WEBHOOK_FORMATS).default('werft') });
export const updateWebhookInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ url: webhookUrl, groups, active: z.boolean() }),
});

export interface WebhookDeliveryDto {
  at: string;
  type: string;
  status: number | null;
  ok: boolean;
  error: string | null;
}

export interface WebhookDto {
  blockedBy?: 'emergency' | 'policy';
  id: string;
  url: string;
  groups: WebhookGroup[];
  format: WebhookFormat;
  /** F10 (ADR 0291): created by the workspace channel – address shown shortened, only pausing in the project */
  managed: boolean;
  active: boolean;
  /** ok · failing (repeated) · stopped (after 24 h errors) · paused (emergency lock) · off (off) */
  state: 'ok' | 'failing' | 'stopped' | 'paused' | 'off';
  failingSince: string | null;
  lastDeliveryAt: string | null;
  createdAt: string;
  createdBy: string | null;
  version: number;
  deliveries: WebhookDeliveryDto[];
}

export interface WebhookCreatedDto {
  webhook: WebhookDto;
  /** Signature key – only in this answer */
  secret: string | null;
}

/** Payload of a service (head) `x-werft-signature: sha256=<hmac(secret, timestamp + "." + body)>` */
export interface WebhookPayload {
  id: string;
  type: string;
  projectId: string;
  entityId: string | null;
  at: string;
}

/* ---------- F10 (ADR 0290): Microsoft app registration in the administration ---------- */
export interface MicrosoftAppDto {
  /** F10 (ADR 0292): the same card serves Google */
  provider: 'microsoft' | 'google';
  /** where the effective app comes from: server = environment variables (win), instance = administration */
  origin: 'server' | 'instance' | null;
  tenant: string | null;
  clientId: string | null;
  hasSecret: boolean;
  setAt: string | null;
  /** redirect addresses to register in Entra ID */
  redirectUris: string[];
  /** WERFT_PLAN_KEY set – Outlook connections need it to store their tokens */
  keyReady: boolean;
}
export const microsoftAppInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      tenant: z.string().trim().regex(/^(common|organizations|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i, 'Bitte eine Tenant-ID (GUID), organizations oder common angeben.'),
      clientId: z.string().trim().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i, 'Die Client-ID ist eine GUID.'),
      /** null/absent = keep the saved secret */
      clientSecret: z.string().trim().min(8).max(500).nullable().optional(),
    })
    .strict())();

/* ---------- F10 (ADR 0291): Teams channel for the whole workspace ---------- */
export interface WorkspaceTeamsDto {
  /** F10 (ADR 0292): Teams or Google Chat, from the address */
  kind: 'teams' | 'gchat' | 'slack' | null;
  /** host of the saved workflow address (the full address is not shown again) */
  host: string | null;
  groups: WebhookGroup[];
  projects: number;
  paused: number;
}
export const workspaceTeamsInput = /* @__PURE__ */ (() =>
  z.object({ opId: opIdSchema, url: webhookUrl.nullable().optional(), groups: z.array(z.enum(TEAMS_GROUPS)).min(1).max(3), off: z.boolean().optional() }).strict())();

/** F10 (ADR 0292): Google OAuth client (Google Cloud console) */
export const googleAppInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      clientId: z.string().trim().regex(/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i, 'Die Client-ID endet auf .apps.googleusercontent.com.'),
      clientSecret: z.string().trim().min(8).max(500).nullable().optional(),
    })
    .strict())();
