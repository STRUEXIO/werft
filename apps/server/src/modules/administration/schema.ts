import { boolean, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { AssistantSettings, Branding, InstanceLimits, Policies, SecurityAlertsSettings, StorageMove } from '@werft/contracts';
import { workspace } from '../workspaces/schema.js';

export const appearance = pgTable(
  'appearance',
  {
    key: text('key').primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    branding: jsonb('branding').$type<Branding>().notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('appearance_workspace_idx').on(t.workspaceId)],
);
export const instanceSettings = pgTable('instance_settings', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Gesamte SMTP-Konfiguration verschlüsselt; kein Klartext-Passwort in Backups. */
  smtp: text('smtp'),
  /** ADR 0221: IMAP-Postfach für den Mail-Eingang, ebenfalls verschlüsselt */
  imap: text('imap'),
  /** 0.154 (ADR 0156): instanzweite Grenzen und Fristen – Servervorgaben sind harte Obergrenzen */
  limits: jsonb('limits').$type<InstanceLimits>(),
  version: integer('version').notNull().default(1),
  /** ADR 0280: file storage chosen in the administration, sealed ({ active, previous } with S3 keys); null = volume */
  storage: text('storage'),
  /** ADR 0280: progress of moving files to the active storage (no secrets) */
  storageMove: jsonb('storage_move').$type<StorageMove>(),
  /** F7, ADR 0282: instance policies (false = off for every workspace) */
  policies: jsonb('policies').$type<Policies>(),
  /** ADR 0283: monitoring token (checksum only) */
  monitoring: jsonb('monitoring').$type<{ hash: string; prefix: string; createdAt: string } | null>(),
  /** ADR 0285: trusted proxies and the header with the client address (environment variables win) */
  network: jsonb('network').$type<{ trusted: string; header: 'x-forwarded-for' | 'x-real-ip' | 'cf-connecting-ip' } | null>(),
  /** F10 (ADR 0290): app registrations for Microsoft (and later Google) – secret sealed, never shown again */
  /** F15 (ADR 0294): AI endpoint of the instance – key sealed, never shown again */
  ai: jsonb('ai').$type<{ kind: 'openai' | 'azure' | 'anthropic'; baseUrl: string; model: string; models?: Partial<Record<'assistant' | 'reading' | 'writing' | 'planning' | 'routine', string>>; keySealed: string | null; setAt: string } | null>(),
  /** F10 (ADR 0293): Jira connection of the instance – token sealed, never shown again */
  jira: jsonb('jira').$type<{ baseUrl: string; auth: 'basic' | 'bearer'; email: string | null; tokenSealed: string; setAt: string } | null>(),
  /** ADR 0302: security alerts – which events, extra recipients, threshold (no secrets) */
  securityAlerts: jsonb('security_alerts').$type<SecurityAlertsSettings | null>(),
  /** ADR 0318: Werft may fetch link addresses (title suggestion, link check) – personal decision, default off */
  linkLookup: boolean('link_lookup').notNull().default(false),
  /** ADR 0360: detail views for people without a choice – side panel (default) or full screen */
  detailDefault: text('detail_default').$type<'sheet' | 'full'>().notNull().default('sheet'),
  /** ADR 0319: AI assistant in the chat – separate from the other AI functions: off (default), for everyone, or for chosen people */
  assistant: jsonb('assistant').$type<AssistantSettings | null>(),
  /** ADR 0337: industries hidden from the template catalog (empty = all shown) */
  catalog: jsonb('catalog').$type<{ hiddenIndustries: string[] } | null>(),
  oauthApps: jsonb('oauth_apps').$type<{ microsoft?: { tenant: string; clientId: string; secretSealed: string; setAt: string } | null; google?: { tenant: string; clientId: string; secretSealed: string; setAt: string } | null } | null>(),
});
export const team = pgTable(
  'team',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    memberIds: jsonb('member_ids').$type<string[]>().notNull().default([]),
    projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
    version: integer('version').notNull().default(1),
    archived: boolean('archived').notNull().default(false),
  },
  (t) => [index('team_workspace_idx').on(t.workspaceId)],
);
