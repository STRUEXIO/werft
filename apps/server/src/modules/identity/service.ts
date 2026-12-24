import { X509Certificate } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { IdentityProviderDto, identityProviderInput } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { notifyMeChanged } from '../../platform/events.js';
import { seal } from '../administration/vault.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { provider, providers } from './repository.js';
import { identityProvider } from './schema.js';

export const providerKey = (id: string, protocol = 'oidc') => `${protocol === 'saml' ? 'saml' : 'oidc'}-${id}`;
/** ADR 0279: entity ID of Werft for one SAML provider (also the metadata address) */
export const samlEntityId = (id: string) => `${config.publicUrl}/saml/${id}/metadata`;

/** PEM certificates (one or more for rotation) – accepts PEM or bare base64; throws on anything else */
export function normalizeCertificates(raw: string): string {
  const blocks = raw.includes('BEGIN CERTIFICATE') ? [...raw.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)].map((m) => m[1]!) : [raw];
  const pems = blocks.map((b) => b.replace(/\s+/g, '')).filter(Boolean).map((b) => `-----BEGIN CERTIFICATE-----\n${b.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----`);
  if (!pems.length || pems.length > 3) throw unprocessable('Bitte ein bis drei Signaturzertifikate (PEM) einfügen.');
  for (const pem of pems) {
    try {
      new X509Certificate(pem);
    } catch {
      throw unprocessable('Das Zertifikat ist kein gültiges X.509-Zertifikat (PEM).');
    }
  }
  return pems.join('\n');
}
export function providerDto(row: typeof identityProvider.$inferSelect): IdentityProviderDto {
  const { secret, ...data } = row;
  const saml = row.protocol === 'saml';
  return {
    ...data,
    protocol: saml ? 'saml' : 'oidc',
    hasSecret: !!secret,
    callbackUrl: saml ? `${config.publicUrl}/saml/${row.id}/acs` : `${config.publicUrl}/api/auth/callback/${providerKey(row.id)}`,
    entityId: saml ? samlEntityId(row.id) : null,
    metadataUrl: saml ? samlEntityId(row.id) : null,
  };
}
export async function loginProviders(userId?: string) {
  const rows = (await providers()).filter((p) => p.enabled);
  const dto = (p: typeof identityProvider.$inferSelect) => ({ id: providerKey(p.id, p.protocol), label: p.label, protocol: (p.protocol === 'saml' ? 'saml' : 'oidc') as 'oidc' | 'saml' });
  if (!userId) return rows.map(dto);
  const available = [];
  for (const p of rows) if (await providerAllows(p, userId)) available.push(dto(p));
  return available;
}
export async function providerAllows(p: typeof identityProvider.$inferSelect, userId: string) {
  if (!p.enabled) return false;
  if (!p.workspaceId) return true;
  const [m] = await db.select({ id: schema.workspace.id }).from(schema.workspaceMember)
    .innerJoin(schema.workspace, eq(schema.workspace.id, schema.workspaceMember.workspaceId))
    .where(and(eq(schema.workspaceMember.workspaceId, p.workspaceId), eq(schema.workspaceMember.userId, userId), eq(schema.workspaceMember.suspended, false), sql`${schema.workspace.archivedAt} is null`));
  return !!m;
}
export async function saveProvider(user: SessionUser, input: z.infer<typeof identityProviderInput>) {
  requireInstanceAdmin(user);
  return runOperation({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'identity.update', request: input }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.identity'))`);
    const old = await provider(input.id, tx);
    if ((old?.version ?? 0) !== input.expectedVersion) throw versionConflict(old ? providerDto(old) : null);
    // Der Issuer ist ein exakter Identifikator; ein abschließender Slash kann dazugehören.
    const issuer = input.issuer;
    // Ein alter subject darf nach Wechsel von Issuer/Client niemals ein anderes Konto bezeichnen.
    if (old && (old.issuer !== issuer || old.clientId !== input.clientId || old.workspaceId !== input.workspaceId || old.protocol !== input.protocol))
      throw unprocessable('Issuer, Client-ID und Arbeitsgruppe sind nach dem Anlegen fest. Lege dafür einen neuen Anbieter an und deaktiviere den bisherigen.');
    const saml = input.protocol === 'saml';
    if (!old && (await providers(tx)).length >= 30) throw unprocessable('Es sind höchstens 30 Anmeldeanbieter möglich.');
    if (!old && (await tx.select({ id: schema.account.id }).from(schema.account).where(eq(schema.account.providerId, providerKey(input.id, input.protocol))).limit(1)).length)
      throw unprocessable('Diese Anbieter-ID gehört zu einer früheren Verbindung. Lege den Anbieter mit einer neuen ID an.');
    if (input.workspaceId && !(await tx.select({ id: schema.workspace.id }).from(schema.workspace).where(eq(schema.workspace.id, input.workspaceId))).length) throw notFound();
    if (!old && !saml && !input.clientSecret) throw unprocessable('Bitte ein Client-Secret eingeben.');
    const row = { id: input.id, issuer, clientId: saml ? '' : input.clientId, label: input.label, workspaceId: input.workspaceId,
      enabled: input.enabled, version: (old?.version ?? 0) + 1, protocol: input.protocol,
      ssoUrl: saml ? input.ssoUrl : null, certificate: saml ? normalizeCertificates(input.certificate ?? '') : null,
      secret: saml ? '' : input.clientSecret ? seal({ owner: input.id, value: input.clientSecret }) : old!.secret };
    await tx.insert(identityProvider).values(row).onConflictDoUpdate({ target: identityProvider.id, set: row });
    // Persönlicher Strom, ohne Anbieter- oder Zugangsdaten.
    await notifyMeChanged(tx, user.id);
    return providerDto(row);
  });
}
