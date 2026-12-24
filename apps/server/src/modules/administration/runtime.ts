import { applyAi } from '../ai/client.js';
import { applyJira } from '../jira/client.js';
import { applyOAuthApps } from '../integrations/microsoft.js';
import { setInstancePolicies } from '../policies/rules.js';
import { setSettingsPolicy } from '../../platform/clientip.js';
import { config } from '../../app/config.js';
import { getInstance } from './repository.js';
import { unseal } from './vault.js';
import { setInstanceLimits } from '../../platform/limits.js';
import { applyStorage } from './storageBackend.js';
import type { z } from 'zod';
import type { imapSchema, smtpSchema, InstanceDto } from '@werft/contracts';
export type Smtp = z.infer<typeof smtpSchema>;
export type Imap = z.infer<typeof imapSchema>;
export const environment = { name: config.instanceName, smtp: config.smtp, imap: config.imap };
export function smtpOf(row: Awaited<ReturnType<typeof getInstance>>): Smtp {
  if (row?.smtp) return unseal<Smtp>(row.smtp);
  const s = environment.smtp;
  return {
    enabled: !!s,
    host: s?.host ?? '',
    port: s?.port ?? 587,
    security: s?.secure ? 'tls' : 'starttls',
    user: s?.user ?? '',
    from: s?.from ?? '',
    password: s?.password ?? '',
  };
}
/** ADR 0221: IMAP from the administration (encrypted), otherwise from the environment */
export function imapOf(row: Awaited<ReturnType<typeof getInstance>>): Imap {
  if (row?.imap) { const v = unseal<Imap>(row.imap); return { ...v, allowSelfSigned: v.allowSelfSigned ?? false }; }
  const s = environment.imap;
  return {
    enabled: !!s,
    host: s?.host ?? '',
    port: s?.port ?? 993,
    security: s && !s.secure ? 'starttls' : 'tls',
    user: s?.user ?? '',
    mailbox: s?.mailbox ?? 'INBOX',
    address: s?.address ?? '',
    allowSelfSigned: s?.allowSelfSigned ?? false,
    password: s?.password ?? '',
  };
}
export function instanceDto(row: Awaited<ReturnType<typeof getInstance>>): InstanceDto {
  const { password, ...smtp } = smtpOf(row);
  const { password: imapPassword, ...imap } = imapOf(row);
  return {
    name: row?.name ?? environment.name,
    version: row?.version ?? 0,
    smtp: { ...smtp, hasPassword: !!password, source: row?.smtp ? 'database' : 'environment' },
    imap: { ...imap, hasPassword: !!imapPassword, source: row?.imap ? 'database' : 'environment' },
  };
}
export async function loadRuntimeSettings() {
  const row = await getInstance(),
    s = smtpOf(row);
  setInstanceLimits(row?.limits ?? null);
  applyStorage(row);
  setInstancePolicies(row?.policies);
  setSettingsPolicy(row?.network ?? null);
  applyOAuthApps(row?.oauthApps);
  applyJira(row?.jira);
  applyAi(row?.ai);
  config.instanceName = row?.name ?? environment.name;
  config.smtp = s.enabled
    ? { host: s.host, port: s.port, secure: s.security === 'tls', user: s.user || null, password: s.password ?? null, from: s.from }
    : null;
  const i = imapOf(row);
  config.imap = i.enabled
    ? { host: i.host, port: i.port, secure: i.security === 'tls', starttls: i.security === 'starttls', allowSelfSigned: !!i.allowSelfSigned, user: i.user, password: i.password ?? '', mailbox: i.mailbox, address: i.address.trim().toLowerCase() }
    : null;
}
