import { z } from 'zod';
import { isProjectPhotoUrl } from './projectPhotos.js';
import { emailSchema, nameSchema, opIdSchema, patchOf, uuidSchema } from './common.js';

/** Only small raster images; neither SVG nor foreign image URLs. */
export const brandImage = z
  .string()
  .max(180_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
  .nullable();
export const brandingSchema = z
  .object({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable(),
    logo: brandImage,
    /** Compact identification mark of the workspace; is not inherited to projects. */
    workspaceIcon: brandImage.optional(),
    /** 0.151 (ADR 0153): Logo for dark background (missing: bright logo on bright badge) */
    logoDark: brandImage.optional(),
    /** 0.151: own Favicon (only instance; missing: Werft symbol) */
    favicon: brandImage.optional(),
    teamId: uuidSchema.nullable(),
    /** ADR 0248: wide picture for project head and lobby card (inherited like the logo) */
    cover: z.union([z
      .string()
      .max(200_000)
      .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/), z.string().max(160).refine(isProjectPhotoUrl)])
      .nullable()
      .optional(),
    /** ADR 0249: vertical focus of the cover picture in percent (0 = top, 50 = middle, 100 = bottom) */
    coverFocus: z.number().int().min(0).max(100).nullable().optional(),
    /** ADR 0247: look of the insight strips (null/absent = inherited; standard „dark“) */
    insights: z.enum(['dark', 'plain', 'accent']).nullable().optional(),
  })
  .strict();
export const INSIGHT_STYLES = ['dark', 'plain', 'accent'] as const;
export type InsightStyle = (typeof INSIGHT_STYLES)[number];
export type Branding = z.infer<typeof brandingSchema>;
/** Briefing AF27: Level of a design or origin of an adopted value */
export type BrandLevel = 'standard' | 'instance' | 'workspace' | 'team' | 'project';
export interface BrandOrigin {
  level: BrandLevel;
  /** Name of the workspace or team (other than zero) */
  name: string | null;
}
/** Design for guest sites without an account (release links, project links, forms): effective project values */
export interface PublicBrandDto {
  color: string | null;
  logo: string | null;
  /** Logo for dark background (missing: bright logo on bright badge) */
  logoDark: string | null;
}
export interface BrandingDto {
  version: number;
  branding: Branding;
  defaults: Branding;
  inherited: Branding;
  effective: Branding;
  /** Briefing AF27: Level of this design */
  level?: BrandLevel;
  /** Briefing AF27: where `inherited` or `defaults` come from – per value */
  origin?: { color: BrandOrigin; logo: BrandOrigin; insights?: BrandOrigin };
  defaultsOrigin?: { color: BrandOrigin; logo: BrandOrigin; insights?: BrandOrigin };
  /** ADR 0248: effective cover picture – loaded by URL (never inlined in this DTO except the own value in `branding`) */
  cover?: { url: string | null; inherited: boolean; origin: BrandOrigin; focus: number };
}
export const brandingInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), branding: brandingSchema });
export const smtpSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().trim().max(253),
    port: z.number().int().min(1).max(65535),
    security: z.enum(['starttls', 'tls']),
    user: z.string().trim().max(254),
    from: z.string().trim().max(254),
    password: z.string().max(2000).optional(),
  })
  .strict()
  .refine((v) => !v.enabled || (!!v.host && z.email().safeParse(v.from).success), 'SMTP-Server und Absender fehlen.');
/** ADR 0221: Mail input (IMAP) in administration – project input and answers by mail */
export const imapSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().trim().max(253),
    port: z.number().int().min(1).max(65535),
    security: z.enum(['tls', 'starttls']),
    user: z.string().trim().max(254),
    mailbox: z.string().trim().min(1).max(200),
    /** Mailbox address – Projects and answers get plus addresses */
    address: z.string().trim().max(254),
    /** ADR 0222: Allow own (self-signed) certificate of the mail server – only for own servers */
    allowSelfSigned: z.boolean().default(false),
    password: z.string().max(2000).optional(),
  })
  .strict()
  .refine((v) => !v.enabled || (!!v.host && !!v.user && z.email().safeParse(v.address).success && !v.address.split('@')[0]!.includes('+')), 'IMAP-Server, Benutzer und Postfachadresse (ohne „+“) fehlen.');
export interface InstanceDto {
  version: number;
  name: string;
  smtp: Omit<z.infer<typeof smtpSchema>, 'password'> & { hasPassword: boolean; source: 'environment' | 'database' };
  imap: Omit<z.infer<typeof imapSchema>, 'password'> & { hasPassword: boolean; source: 'environment' | 'database' };
}
export const instanceInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().min(0),
  patch: patchOf({ name: nameSchema.max(80), smtp: smtpSchema, imap: imapSchema }),
});
/* ---------- 0.154 (ADR 0156): Limits, deadlines, memory ---------- */
const posInt = (max: number) => z.number().int().min(1).max(max).nullable();
export const instanceLimitsSchema = z
  .object({
    /** Instance-wide upload upper limit in MB (only lower – the server default remains upper limit) */
    maxUploadMb: posInt(100_000).optional(),
    /** Storage in the trash in days */
    trashDays: posInt(3650).optional(),
    /** Requirements for new release links: Standard runtime and longest allowed runtime in days */
    shareDefaultDays: posInt(3650).optional(),
    shareMaxDays: posInt(3650).optional(),
    /** ADR 0215: Defined “Respond in the course” for tasks from comments (zero = Werft standard: off) */
    commentTaskReply: z.boolean().nullable().optional(),
    /** ADR 0281: retention of the audit log in days (30–3650; null = server default) */
    auditDays: z.number().int().min(30, 'Mindestens 30 Tage.').max(3650).nullable().optional(),
    /** ADR 0300: retention of the delivery log in days (7–3650; null = server default) and whether subjects are kept */
    deliveryDays: z.number().int().min(7, 'Mindestens 7 Tage.').max(3650).nullable().optional(),
    deliverySubjects: z.boolean().nullable().optional(),
  })
  .strict();
export type InstanceLimits = z.infer<typeof instanceLimitsSchema> & {
  /**
   * 0.156.1 (R156-02): promised term of protection when shortening – per change “`days` Applicable until
   * `until`Effective is the maximum of target value and all pledges still ongoing; a later change does not
   * terminate a pledge prematurely.
   */
  trashGuards?: { days: number; until: string }[];
  /** Old form (0.154–0.156): a promise – taken over when reading in `trashGuards` */
  trashPrevDays?: number | null;
  trashChangedAt?: string | null;
};
export const limitsInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), limits: instanceLimitsSchema });
export type Origin = 'server' | 'instance';
export interface StorageDto {
  version: number;
  timeZone: { value: string; origin: 'server' };
  upload: { effectiveMb: number; serverMb: number; instanceMb: number | null; origin: Origin; proxyKnown: false };
  /** Further upload paths with their own fixed limits */
  paths: { key: 'files' | 'attachments' | 'versions' | 'forms' | 'cover' | 'docsImport' | 'mail'; maxMb: number; note?: string }[];
  forms: { perFileMb: number; perField: number; types: string[] };
  preview: { enabled: boolean; maxMb: number; maxPages: number; timeoutS: number; origin: 'server' };
  usage: { files: number; versions: number; currentBytes: number; olderBytes: number; trashBytes: number; attachmentsBytes: number; pageAssetsBytes: number };
  disk: { freeBytes: number; totalBytes: number } | null;
  /** ADR 0276: where files are stored – the local volume or an S3-compatible service (endpoint and bucket, no keys) */
  backend: { kind: 'volume' } | { kind: 's3'; endpoint: string; bucket: string };
  retention: { serverDays: number; instanceDays: number | null; effectiveDays: number; origin: Origin; /** Longest still running promise when shortening (zero = none) */ protectedDays: number | null; protectedUntil: string | null; inTrash: { files: number; attachments: number; pages: number; projects: number } };
  shares: { defaultDays: number | null; maxDays: number | null };
  /** ADR 0281: audit log retention (server default from WERFT_AUDIT_DAYS, instance may change it) */
  audit: { serverDays: number; instanceDays: number | null; effectiveDays: number; entries: number };
  /** ADR 0300 */
  deliveries: { serverDays: number; instanceDays: number | null; effectiveDays: number; entries: number; subjects: boolean; subjectsSource: 'environment' | 'instance' | 'default' };
  /** ADR 0215 */
  comments: { taskReply: boolean | null };
  backup: { state: 'unmonitored' | 'ok' | 'failed' | 'stale' | 'invalid'; at: string | null; detail: string | null };
}

export const teamInput = z.object({
  deputy: z.object({ userId: z.string().min(1).max(100), from: z.string().datetime(), until: z.string().datetime() }).strict().nullable().optional(),
  leadId: z.string().min(1).max(100).nullable().optional(),
  opId: opIdSchema,
  expectedVersion: z.number().int().min(0),
  id: uuidSchema,
  name: nameSchema,
  memberIds: z.array(z.string().min(1).max(100)).max(1000),
  projectIds: z.array(uuidSchema).max(1000),
  archived: z.boolean().default(false),
});
export interface TeamDto {
  deputy?: { userId: string; from: string; until: string } | null;
  leadId?: string | null;
  scimManaged?: boolean;
  id: string;
  workspaceId: string;
  name: string;
  memberIds: string[];
  projectIds: string[];
  version: number;
  archived: boolean;
}
export interface AdminUserDto {
  id: string;
  name: string;
  email: string;
  isInstanceAdmin: boolean;
  updatedAt: string;
}
export interface AdminUserDetailDto extends AdminUserDto {
  loginBlocked: boolean;
  image: string | null; createdAt: string; emailVerified: boolean; linkGuest: boolean;
  eligibleProviders: { label: string; protocol: 'oidc' | 'saml' }[];
  sessionCount: number; passkeyCount: number; providerCount: number; hasPassword: boolean;
  /** F7, ADR 0282 */
  adminScopes: ('users' | 'audit' | 'workspaces')[];
}
export interface AdminUserTeamsDto { items: { id: string; name: string; workspaceId: string; workspaceName: string; version: number; member: boolean; archived: boolean; canJoin: boolean }[] }
export const adminEmailInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.string().datetime(), email: emailSchema }).strict())();
export const adminTeamMemberInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(1), member: z.boolean() }).strict())();
export interface AdminUserWorkspacesDto {
  canAssign: boolean;
  reason: 'link_guest' | 'unverified' | null;
  items: { id: string; name: string; archived: boolean; membership: { role: 'admin' | 'member' | 'guest'; suspended: boolean; version: number } | null }[];
}
export const assignUserWorkspaceInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, workspaceId: uuidSchema, role: z.enum(['member', 'admin']) }).strict())();
export const adminUserInput = z.object({ opId: opIdSchema, expectedVersion: z.string().datetime(), isInstanceAdmin: z.boolean(), /** F7, ADR 0282: delegated parts of the administration */ adminScopes: z.array(z.enum(['users', 'audit', 'workspaces'])).max(3).optional() });
export const profileInput = z.object({ opId: opIdSchema, expectedVersion: z.string().datetime(), name: nameSchema, image: brandImage });

/* ---------- Operational view (E)ADR 0068 – only operational data, no project content ---------- */

export type QuarantineReason = 'unrouted' | 'paused' | 'archived' | 'reply' | 'error';

export interface OperationsDto {
  checkedAt: string;
  mail: {
    configured: boolean;
    /** Server and mailbox without access data */
    server: string | null;
    address: string | null;
    pollSeconds: number;
    /** Last retrieval of this server process (for several instances: the responding one) */
    lastPoll: { at: string; ok: boolean; seen: number; results: Record<string, number>; error: string | null } | null;
    lastSuccessAt: string | null;
  };
  quarantine: {
    retentionDays: number;
    total: number;
    byReason: Record<QuarantineReason, number>;
    /** Latest entries: only time, reason and sender domain – no subject, no address, no content */
    items: { id: string; at: string; reason: QuarantineReason; senderDomain: string | null; detail: string | null }[];
  };
  automations: {
    rules: { active: number; paused: number; error: number };
    /** Runs of the last seven days */
    runs: { done: number; skipped: number; failed: number };
    /** Disrupted rules: Workspace, recipe, fixed reason – no rule or project name */
    errorRules: { id: string; workspace: string; recipe: string; problem: string | null; since: string }[];
    /** Failed runs per workspace and recipe (without basic text – this can contain project content) */
    failedRuns: { workspace: string; recipe: string; count: number; lastAt: string }[];
  };
  jobs: {
    pending: number;
    running: number;
    /** Final failed orders of the last 14 days per type */
    failed: { kind: string; count: number; lastAt: string; lastError: string | null }[];
  };
}

export const quarantineDiscardInput = z.object({ opId: opIdSchema });
export const mailPollInput = z.object({ opId: opIdSchema });
export interface MailPollResultDto {
  ok: boolean;
  seen: number;
  results: Record<string, number>;
  error: string | null;
}

/** ADR 0222: Check IMAP connection – with the information from the form (without password: the saved one) */
export const imapVerifyInput = z.object({ imap: imapSchema.optional() }).strict();
export interface ImapVerifyDto { ok: boolean; messages?: number; unseen?: number; step?: 'dns' | 'connect' | 'tls' | 'login' | 'mailbox'; message?: string; code?: string | null }

/* ---------- ADR 0280: file storage in the administration ---------- */

const s3Fields = {
  endpoint: z
    .string()
    .trim()
    .max(300)
    .refine((v) => {
      try {
        const u = new URL(v);
        return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.search && !u.hash;
      } catch {
        return false;
      }
    }, 'Bitte eine Adresse wie https://s3.eu-central-1.amazonaws.com eingeben.'),
  region: z.string().trim().min(1).max(60).regex(/^[a-z0-9-]+$/i, 'Ungültige Region.'),
  bucket: z.string().trim().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/, 'Ungültiger Bucket-Name.'),
  prefix: z.string().trim().max(200).regex(/^[A-Za-z0-9._\-/]*$/, 'Nur Buchstaben, Ziffern und . _ - /').default(''),
  pathStyle: z.boolean().default(true),
  accessKeyId: z.string().trim().min(1).max(200),
  /** empty = retain the stored key (same access key ID) */
  secretAccessKey: z.string().max(500).optional(),
  /** http Explicit only (internal network) */
  allowHttp: z.boolean().default(false),
};
export const storageTargetSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('volume') }).strict(), z.object({ kind: z.literal('s3'), ...s3Fields }).strict()]);
export const storageCheckInput = z.object({ target: storageTargetSchema }).strict();
export const storageBackendInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), target: storageTargetSchema }).strict();

export interface StorageMove {
  state: 'running' | 'done' | 'failed';
  from: 'volume' | 's3';
  to: 'volume' | 's3';
  total: number;
  copied: number;
  skipped: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  detail: string | null;
}

export interface StorageBackendDto {
  version: number;
  /** server = WERFT_S3_* is set (fixed by the operator); instance = chosen here; default = local volume */
  origin: 'server' | 'instance' | 'default';
  active: { kind: 'volume' } | { kind: 's3'; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; accessKeyId: string; hasSecret: boolean };
  move: StorageMove | null;
}

/* ---------- ADR 0281: audit log ---------- */

export interface AuditEntryDto {
  id: number;
  at: string;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  projectId: string | null;
  projectName: string | null;
  target: string | null;
  via: string;
  ip: string | null;
  detail: unknown;
}
export interface AuditPageDto {
  items: AuditEntryDto[];
  /** id for the next (older) page, null = end */
  next: number | null;
  /** retention in days and where it comes from */
  retentionDays: number;
}
export const AUDIT_GROUPS = ['auth', 'access', 'settings', 'approvals', 'finance', 'export', 'data'] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

/* ---------- ADR 0283: monitoring ---------- */
export interface MonitoringDto {
  /** server = WERFT_METRICS_TOKEN set; instance = token created here; off = /metrics answers 404 */
  origin: 'server' | 'instance' | 'off';
  prefix: string | null;
  createdAt: string | null;
  url: string;
  /** only in the answer that created it */
  secret?: string | null;
}

/* ---------- ADR 0285: client address behind proxies ---------- */
export const CLIENT_IP_HEADERS = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'] as const;
export interface NetworkDto {
  /** effective values and where each comes from (server = environment variable, instance = set here, default) */
  trusted: string;
  trustedOrigin: 'server' | 'instance' | 'default';
  header: (typeof CLIENT_IP_HEADERS)[number];
  headerOrigin: 'server' | 'instance' | 'default';
  /** the address Werft determines for this very request, and the direct peer – to check the setting */
  yourAddress: string | null;
  peer: string | null;
  peerTrusted: boolean;
}
export const networkInput = z
  .object({
    opId: opIdSchema,
    /** null = back to the default */
    trusted: z.string().trim().max(2000).nullable(),
    header: z.enum(CLIENT_IP_HEADERS).nullable(),
  })
  .strict();

/* ---------- F14 (ADR 0287): rights of data subjects ---------- */
export type DeletionBlockerKind = 'last_instance_admin' | 'last_workspace_admin' | 'last_project_lead' | 'managed';
export interface DeletionPreviewDto {
  name: string;
  blockers: { kind: DeletionBlockerKind; names: string[] }[];
  counts: { workspaces: number; projects: number; privateAreas: number; tasksCreated: number; comments: number; timeEntries: number };
}

/* ---------- ADR 0300: delivery log ---------- */
export const DELIVERY_CHANNELS = ['mail', 'webhook', 'teams', 'slack', 'gchat'] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];
export const DELIVERY_STATUSES = ['queued', 'sent', 'failed', 'skipped', 'logged'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
/** mail kinds; webhook and chat rows carry the event type as kind */
export const MAIL_KINDS = ['invitation', 'sign-in-link', 'password-reset', 'email-change', 'email-changed', 'security-alert', 'notification', 'digest', 'form-confirmation', 'intake-reply', 'reply-rejected', 'ai-weekly', 'other'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];
export interface DeliveryEntryDto {
  id: number;
  at: string;
  channel: DeliveryChannel;
  kind: string;
  recipient: string;
  subject: string | null;
  workspaceName: string | null;
  projectName: string | null;
  actorEmail: string | null;
  trigger: 'person' | 'rule' | 'system';
  status: DeliveryStatus;
  error: string | null;
  attempts: number;
  doneAt: string | null;
}
export interface DeliveryPageDto {
  items: DeliveryEntryDto[];
  next: number | null;
  retentionDays: number;
}

/* ---------- ADR 0302: security alerts to the administration ---------- */
export const SECURITY_ALERTS = ['failed-sign-ins', 'admin-granted', 'token-created', 'sign-in-config', 'emergency-access', 'access-probing', 'bulk-export'] as const;
export type SecurityAlert = (typeof SECURITY_ALERTS)[number];
export const securityAlertsSchema = z.object({
  enabled: z.boolean(),
  events: z.array(z.enum(SECURITY_ALERTS)).max(SECURITY_ALERTS.length),
  /** further recipients besides the instance admins, e.g. the security team */
  extraRecipients: z.array(z.string().trim().toLowerCase().email('Bitte gültige E-Mail-Adressen angeben.').max(254)).max(20),
  /** failed sign-ins for one address or from one network address within 15 minutes */
  failedThreshold: z.number().int().min(3, 'Mindestens 3.').max(1000),
});
export type SecurityAlertsSettings = z.infer<typeof securityAlertsSchema>;
export const securityAlertsInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().min(0), settings: securityAlertsSchema });
export interface SecurityAlertsDto {
  version: number;
  settings: SecurityAlertsSettings;
  /** environment variables win: WERFT_SECURITY_ALERTS (on/off), WERFT_SECURITY_ALERT_TO (addresses) */
  enabledSource: 'environment' | 'instance' | 'default';
  recipientsSource: 'environment' | 'instance';
  admins: string[];
  mailConfigured: boolean;
}
