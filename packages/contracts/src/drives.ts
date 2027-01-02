import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';

/* ---------- ADR 0363: external file storage (OneDrive/SharePoint, OpenCloud, Nextcloud, WebDAV) ---------- */

/**
 * A storage service is set up once by an instance admin. People connect their own account to it (personal mode,
 * the service's own rights apply), or an admin sets up a service account for the team (service mode, Werft's
 * project rights decide who sees a linked file). Werft links files by default and never syncs folders.
 */
export const DRIVE_KINDS = ['onedrive', 'opencloud', 'nextcloud', 'webdav'] as const;
export type DriveKind = (typeof DRIVE_KINDS)[number];

/** How people sign in with their own account */
export const DRIVE_SIGN_INS = ['oauth', 'password'] as const;
export type DriveSignIn = (typeof DRIVE_SIGN_INS)[number];

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.hash && !u.search;
    } catch {
      return false;
    }
  }, 'Bitte eine Adresse mit https:// ohne Zugangsdaten angeben.')
  .transform((v) => v.replace(/\/+$/, ''));

/** Microsoft tenant: common, organizations, consumers, a GUID or a domain */
export const msTenantSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(common|organizations|consumers|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9-]+(\.[a-z0-9-]+)+)$/, 'Ungültiger Mandant.');

export const driveServiceConfigSchema = z
  .object({
    /** OpenCloud/Nextcloud: server address; WebDAV: address of the WebDAV folder */
    baseUrl: httpsUrl.optional(),
    signIn: z.enum(DRIVE_SIGN_INS),
    /** OIDC issuer (OpenCloud: the server itself with the built-in IdP, or a Keycloak realm) */
    issuer: httpsUrl.optional(),
    clientId: z.string().trim().min(1).max(200).optional(),
    /** OneDrive: Microsoft tenant (common = work/school and personal accounts) */
    tenant: msTenantSchema.optional(),
    /** OneDrive: use the Microsoft app from the administration (Integrations) */
    useMicrosoftApp: z.boolean().optional(),
    /** OneDrive: include SharePoint libraries (Sites.Read.All) */
    sharePoint: z.boolean().optional(),
    /** ask for write access (needed later for saving into the service) */
    write: z.boolean().optional(),
    /** the server is in the own network – allow its private address (only the hosts of this service) */
    internal: z.boolean().optional(),
    /** people may also copy files into Werft */
    allowCopy: z.boolean().optional(),
    /** guests may open files linked through a service account */
    allowGuests: z.boolean().optional(),
  })
  .strict();
export type DriveServiceConfig = z.infer<typeof driveServiceConfigSchema>;

export const driveServiceInput = z
  .object({
    opId: opIdSchema,
    expectedVersion: z.number().int().positive().optional(),
    kind: z.enum(DRIVE_KINDS),
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    config: driveServiceConfigSchema,
    /** undefined/null = keep the saved secret, '' = remove it */
    clientSecret: z.string().max(500).nullable().optional(),
    /** null = all workspaces */
    workspaceIds: z.array(uuidSchema).max(500).nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const need = (ok: unknown, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', path: [path], message });
    };
    if (v.kind === 'onedrive') {
      need(v.config.signIn === 'oauth', 'config', 'OneDrive verbindet sich immer über die Microsoft-Anmeldung.');
      need(v.config.useMicrosoftApp || v.config.clientId, 'config', 'Bitte eine Client-ID angeben oder die Microsoft-App aus der Verwaltung verwenden.');
    } else {
      need(v.config.baseUrl, 'config', 'Bitte die Adresse des Servers angeben.');
      if (v.config.signIn === 'oauth') {
        need(v.kind === 'opencloud', 'config', 'Anmeldung per OpenID Connect gibt es hier nur für OpenCloud – sonst App-Passwort.');
        need(v.config.clientId, 'config', 'Bitte die Client-ID angeben.');
      }
    }
  });

export interface DriveServiceDto {
  id: string;
  kind: DriveKind;
  name: string;
  enabled: boolean;
  config: DriveServiceConfig;
  hasSecret: boolean;
  workspaceIds: string[] | null;
  version: number;
  /** address to register as redirect URI with the identity provider */
  redirectUri: string;
  /** OneDrive with the Microsoft app from the administration: is it set up? */
  microsoftAppReady: boolean;
  /** how many personal connections and service accounts exist */
  accounts: number;
  serviceAccounts: number;
}

/** Roots of a service account (OneDrive/SharePoint app access) */
export const driveRootRefSchema = z
  .string()
  .trim()
  .max(400)
  .regex(/^(site:[^\s]+|user:[^\s]+|drive:[^\s]+|path:\/[^\n]*)$/, 'Ungültiger Bereich.');

export const driveServiceAccountInput = z
  .object({
    opId: opIdSchema,
    label: z.string().trim().min(1).max(80),
    /** app = Microsoft app access (client credentials); password = user name + password/app token */
    method: z.enum(['app', 'password']),
    username: z.string().trim().min(1).max(200).optional(),
    password: z.string().min(1).max(500).optional(),
    /** what the account offers (OneDrive app: site:/user:/drive:, otherwise optional path:/folder) */
    roots: z.array(z.object({ label: z.string().trim().min(1).max(80), ref: driveRootRefSchema }).strict()).max(20),
    /** null = all workspaces the service is enabled for */
    workspaceIds: z.array(uuidSchema).max(500).nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.method === 'password' && (!v.username || !v.password)) ctx.addIssue({ code: 'custom', path: ['password'], message: 'Bitte Benutzername und Passwort bzw. App-Token angeben.' });
    if (v.method === 'app' && !v.roots.length) ctx.addIssue({ code: 'custom', path: ['roots'], message: 'Bitte mindestens einen Bereich angeben (Site, Person oder Laufwerk).' });
  });

/** Admin: start signing in a technical account with OAuth (it becomes a service account) */
export const driveServiceOAuthInput = z
  .object({
    label: z.string().trim().min(1).max(80),
    roots: z.array(z.object({ label: z.string().trim().min(1).max(80), ref: driveRootRefSchema }).strict()).max(20),
    workspaceIds: z.array(uuidSchema).max(500).nullable(),
  })
  .strict();

export const drivePasswordInput = z.object({ opId: opIdSchema, username: z.string().trim().min(1).max(200), password: z.string().min(1).max(500) }).strict();

export interface DriveAccountDto {
  id: string;
  serviceId: string;
  /** null = service account */
  personal: boolean;
  label: string;
  /** account name at the service (address or user name) */
  account: string;
  state: 'ok' | 'reauth' | 'error';
  error: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** service accounts only */
  roots?: { label: string; ref: string }[];
  workspaceIds?: string[] | null;
}

/** What a person sees: services they may use and their own connections */
export interface MyDrivesDto {
  services: { id: string; kind: DriveKind; name: string; signIn: DriveSignIn; allowCopy: boolean }[];
  accounts: DriveAccountDto[];
}

/** For a project: accounts the person may browse here (own + service accounts of this workspace) */
export interface ProjectDrivesDto {
  allowed: boolean;
  accounts: (DriveAccountDto & { serviceName: string; kind: DriveKind; signIn: DriveSignIn; allowCopy: boolean })[];
  /** services the person could still connect */
  connectable: { id: string; kind: DriveKind; name: string; signIn: DriveSignIn }[];
}

export interface DriveRootDto {
  id: string;
  name: string;
  kind: 'personal' | 'project' | 'shared' | 'library' | 'folder';
}

export interface DriveItemDto {
  /** opaque reference (per service) */
  id: string;
  name: string;
  folder: boolean;
  size: number | null;
  mime: string | null;
  modifiedAt: string | null;
}

export interface DriveListDto {
  items: DriveItemDto[];
  /** more entries exist than were listed */
  truncated: boolean;
}

export const driveLinkInput = z
  .object({
    opId: opIdSchema,
    folderId: uuidSchema.nullable(),
    accountId: uuidSchema,
    root: z.string().min(1).max(400),
    item: z.string().min(1).max(2000),
    mode: z.enum(['link', 'copy']),
  })
  .strict();

/** On a file: the entry is a file in an external service (ADR 0363) */
export interface RemoteFileDto {
  serviceId: string;
  serviceName: string;
  kind: DriveKind;
  /** personal = each person opens it with their own account; service = through the service account */
  mode: 'personal' | 'service';
  mime: string;
  size: number | null;
  modifiedAt: string | null;
}

export interface RemoteStatusDto {
  webUrl?: string | null;
  mime?: string | null;
  /** ok | no_account (connect first) | no_access (the service refuses) | missing (moved or deleted) | reauth | unavailable */
  state: 'ok' | 'no_account' | 'no_access' | 'missing' | 'reauth' | 'unavailable';
  name?: string;
  size?: number | null;
  modifiedAt?: string | null;
  /** changed at the service since it was linked */
  changed?: boolean;
  serviceId: string;
  canCopy: boolean;
}

export const remoteCopyInput = z.object({ opId: opIdSchema }).strict();
