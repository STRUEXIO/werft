/*
 * F10 (ADR 0290): the Microsoft app registration (Entra ID) kept in the administration – used for Outlook calendar
 * connections. The secret is sealed in the vault and never shown again; environment variables win.
 */
import { sql } from 'drizzle-orm';
import type { MicrosoftAppDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { badRequest } from '../../app/errors.js';
import { schema } from '../../platform/db/index.js';
import { oauthApp, setOAuthApp, type OAuthProvider } from '../../platform/oauthApps.js';
import { runOperation } from '../../platform/ops.js';
import { getInstance } from '../administration/repository.js';
import { seal, unseal } from '../administration/vault.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { calendarKey } from '../planning/service.js';

type Saved = NonNullable<NonNullable<NonNullable<Awaited<ReturnType<typeof getInstance>>>['oauthApps']>['microsoft']>;
type Apps = { microsoft?: Saved | null; google?: Saved | null };

/** for loadRuntimeSettings */
export function applyOAuthApps(apps: Apps | null | undefined) {
  for (const provider of ['microsoft', 'google'] as const) {
    const saved = apps?.[provider];
    if (!saved) {
      setOAuthApp(provider, null);
      continue;
    }
    try {
      setOAuthApp(provider, { tenant: saved.tenant, clientId: saved.clientId, clientSecret: unseal<string>(saved.secretSealed) });
    } catch {
      setOAuthApp(provider, null);
    }
  }
}
const savedOf = async (provider: OAuthProvider) => ((await getInstance())?.oauthApps as Apps | null | undefined)?.[provider] ?? null;

export async function appDto(actor: SessionUser, provider: OAuthProvider): Promise<MicrosoftAppDto> {
  requireInstanceAdmin(actor);
  const saved = await savedOf(provider);
  const eff = oauthApp(provider);
  const origin = eff?.origin ?? null;
  return {
    provider,
    origin,
    tenant: provider === 'google' ? null : origin === 'server' ? eff!.tenant : (saved?.tenant ?? null),
    clientId: origin === 'server' ? eff!.clientId : (saved?.clientId ?? null),
    hasSecret: origin === 'server' || !!saved,
    setAt: origin === 'server' ? null : (saved?.setAt ?? null),
    redirectUris: [`${config.publicUrl}/api/me/planning/oauth/callback`],
    // WERFT_PLAN_KEY or, without it, derived from WERFT_SECRET (as the personal planning does)
    keyReady: (() => {
      try {
        calendarKey();
        return true;
      } catch {
        return false;
      }
    })(),
  };
}

async function save(actor: SessionUser, provider: OAuthProvider, opId: string, value: Saved | null, kind: string) {
  await runOperation({ scope: 'instance', actorId: actor.id, opId, kind, request: value ? { tenant: value.tenant, clientId: value.clientId } : { removed: true } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    const apps = { ...(row?.oauthApps ?? {}), [provider]: value };
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, oauthApps: apps })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { oauthApps: apps } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return {};
  }, () => ({}));
  applyOAuthApps({ ...((await getInstance())?.oauthApps as Apps | null | undefined), [provider]: value });
}

export async function setApp(actor: SessionUser, provider: OAuthProvider, input: { opId: string; tenant?: string; clientId: string; clientSecret?: string | null }) {
  requireInstanceAdmin(actor);
  const saved = await savedOf(provider);
  const secret = input.clientSecret ?? (saved && saved.clientId.toLowerCase() === input.clientId.toLowerCase() ? unseal<string>(saved.secretSealed) : null);
  if (!secret) throw badRequest('Bitte den geheimen Clientschlüssel angeben.');
  await save(actor, provider, input.opId, { tenant: (input.tenant ?? 'common').toLowerCase(), clientId: input.clientId.toLowerCase(), secretSealed: seal(secret), setAt: new Date().toISOString() }, `instance.integration.${provider}`);
  return appDto(actor, provider);
}

export async function removeApp(actor: SessionUser, provider: OAuthProvider, opId: string) {
  requireInstanceAdmin(actor);
  await save(actor, provider, opId, null, `instance.integration.${provider}.remove`);
  return appDto(actor, provider);
}
