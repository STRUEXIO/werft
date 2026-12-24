import { boolean, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { ts } from '../../platform/db/types.js';
import { workspace } from '../workspaces/schema.js';

export const identityProvider = pgTable('identity_provider', {
  id: uuid('id').primaryKey(),
  label: text('label').notNull(),
  issuer: text('issuer').notNull(),
  clientId: text('client_id').notNull(),
  secret: text('secret').notNull(),
  workspaceId: uuid('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  version: integer('version').notNull().default(1),
  /** ADR 0279: 'oidc' (issuer = OpenID issuer) or 'saml' (issuer = IdP entity ID, no client/secret) */
  protocol: text('protocol').notNull().default('oidc'),
  /** SAML: single sign-on address of the identity provider (HTTP-Redirect binding) */
  ssoUrl: text('sso_url'),
  /** SAML: signing certificate(s) of the identity provider, PEM – public, not secret */
  certificate: text('certificate'),
});

/**
 * ADR 0279: short-lived SAML state, shared by all server processes – issued request IDs (InResponseTo), the context of
 * a started sign-in or link (`ctx:<request id>`) and IDs of accepted assertions (replay protection).
 */
export const samlCache = pgTable('saml_cache', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [index('saml_cache_expires_idx').on(t.expiresAt)]);
