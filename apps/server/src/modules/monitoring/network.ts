/*
 * ADR 0285: which proxies may name the client address. Environment variables (`WERFT_TRUSTED_PROXIES`,
 * `WERFT_CLIENT_IP_HEADER`) win; otherwise the instance setting; otherwise "private" + X-Forwarded-For.
 * A change reaches every server process through `pg_notify('werft_settings')`.
 */
import { sql } from 'drizzle-orm';
import type { NetworkDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { AppError } from '../../app/errors.js';
import { DEFAULT_POLICY, envPolicy, invalidEntries, isTrusted, normalizeIp, resolveClientIp, setSettingsPolicy, type ClientIpHeader } from '../../platform/clientip.js';
import { schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { getInstance } from '../administration/repository.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';

export async function networkDto(actor: SessionUser, headers: Headers, socket: string | null): Promise<NetworkDto> {
  requireInstanceAdmin(actor);
  const saved = (await getInstance())?.network ?? null;
  const env = envPolicy();
  const trusted = env.trusted ?? saved?.trusted ?? DEFAULT_POLICY.trusted;
  const header = env.header ?? saved?.header ?? DEFAULT_POLICY.header;
  const peer = normalizeIp(socket);
  return {
    trusted,
    trustedOrigin: env.trusted ? 'server' : saved?.trusted ? 'instance' : 'default',
    header,
    headerOrigin: env.header ? 'server' : saved?.header ? 'instance' : 'default',
    yourAddress: resolveClientIp(headers, socket, { trusted, header }),
    peer,
    peerTrusted: peer ? isTrusted(peer, trusted) : false,
  };
}

export async function setNetwork(
  actor: SessionUser,
  input: { opId: string; trusted: string | null; header: ClientIpHeader | null },
  headers: Headers,
  socket: string | null,
) {
  requireInstanceAdmin(actor);
  const trusted = input.trusted?.split(/[\s,]+/).filter(Boolean).join(', ') || null;
  if (trusted) {
    const bad = invalidEntries(trusted);
    if (bad.length) throw new AppError(400, 'bad_request', `Ungültige Proxy-Adressen: ${bad.slice(0, 5).join(', ')}`);
  }
  const value = trusted || input.header ? { trusted: trusted ?? DEFAULT_POLICY.trusted, header: input.header ?? DEFAULT_POLICY.header } : null;
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.network', request: value ?? { reset: true } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, network: value })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { network: value } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return {};
  }, () => ({}));
  setSettingsPolicy(value);
  return networkDto(actor, headers, socket);
}
