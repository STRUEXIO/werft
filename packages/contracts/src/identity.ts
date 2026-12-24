import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';

export const IDENTITY_PROTOCOLS = ['oidc', 'saml'] as const;
export type IdentityProtocol = (typeof IDENTITY_PROTOCOLS)[number];
const httpsUrl = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash;
  } catch {
    return false;
  }
};

/** ADR 0279: OIDC (issuer, client, secret) or SAML 2.0 (IdP entity ID as issuer, SSO address, signing certificate) */
export const identityProviderInput = z
  .object({
    opId: opIdSchema,
    id: uuidSchema,
    expectedVersion: z.number().int().min(0),
    label: z.string().trim().min(1).max(80),
    protocol: z.enum(IDENTITY_PROTOCOLS).default('oidc'),
    issuer: z.string().trim().min(1).max(500),
    clientId: z.string().trim().max(500).default(''),
    clientSecret: z.string().min(1).max(4000).optional(),
    ssoUrl: z.string().trim().max(1000).nullable().default(null),
    certificate: z.string().trim().max(20000).nullable().default(null),
    workspaceId: uuidSchema.nullable(),
    enabled: z.boolean(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.protocol === 'oidc') {
      if (!httpsUrl(v.issuer) || new URL(v.issuer).search) ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'Bitte eine HTTPS-Issuer-Adresse ohne Zugangsdaten, Abfrage oder Fragment eingeben.' });
      if (!v.clientId) ctx.addIssue({ code: 'custom', path: ['clientId'], message: 'Bitte die Client-ID eingeben.' });
    } else {
      if (!v.ssoUrl || !httpsUrl(v.ssoUrl)) ctx.addIssue({ code: 'custom', path: ['ssoUrl'], message: 'Bitte die HTTPS-Adresse für die Anmeldung (Single Sign-On) eingeben.' });
      if (!v.certificate) ctx.addIssue({ code: 'custom', path: ['certificate'], message: 'Bitte das Signaturzertifikat des Anbieters einfügen.' });
      if (v.clientSecret) ctx.addIssue({ code: 'custom', path: ['clientSecret'], message: 'SAML braucht kein Client-Secret.' });
    }
  });

export interface IdentityProviderDto {
  id: string;
  label: string;
  issuer: string;
  clientId: string;
  workspaceId: string | null;
  enabled: boolean;
  hasSecret: boolean;
  version: number;
  /** OIDC: redirect URI · SAML: assertion consumer service (ACS) */
  callbackUrl: string;
  protocol: IdentityProtocol;
  ssoUrl: string | null;
  certificate: string | null;
  /** SAML: entity ID of Werft (service provider) and its metadata address */
  entityId: string | null;
  metadataUrl: string | null;
}
export interface LoginProviderDto { id: string; label: string; protocol: IdentityProtocol }
