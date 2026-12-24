import { and, eq, lt, sql } from 'drizzle-orm';
import type { DeliveryChannel, DeliveryStatus, InstanceLimits, MailKind } from '@werft/contracts';
import { db, schema, type Tx } from './db/index.js';
import { audit } from './audit.js';
import { instanceLimits } from './limits.js';

/**
 * ADR 0300: delivery log. `record` writes one row (in the caller's transaction for mails, so a rolled-back change leaves
 * no entry); `settle` sets the outcome. Mails that matter for account security are also written to the audit log.
 */
export const serverDeliveryDays = () => {
  const n = Number(process.env.WERFT_DELIVERY_DAYS ?? 90);
  return Number.isFinite(n) && n >= 7 ? Math.min(Math.round(n), 3650) : 90;
};
export const effectiveDeliveryDays = (l: InstanceLimits = instanceLimits()) => l.deliveryDays ?? serverDeliveryDays();

/** F13: the environment wins (`WERFT_DELIVERY_SUBJECTS=on|off`), then the administration; default off */
export function deliverySubjects(l: InstanceLimits = instanceLimits()): { value: boolean; source: 'environment' | 'instance' | 'default' } {
  const env = process.env.WERFT_DELIVERY_SUBJECTS?.trim().toLowerCase();
  if (env === 'on' || env === 'off' || env === 'true' || env === 'false' || env === '1' || env === '0') return { value: ['on', 'true', '1'].includes(env), source: 'environment' };
  if (typeof l.deliverySubjects === 'boolean') return { value: l.deliverySubjects, source: 'instance' };
  return { value: false, source: 'default' };
}

/** mails that change or grant access to an account – also in the audit log */
export const SECURITY_MAILS: ReadonlySet<string> = new Set<MailKind>(['invitation', 'sign-in-link', 'password-reset', 'email-change', 'email-changed']);

export interface DeliveryRecord {
  channel: DeliveryChannel;
  kind: string;
  recipient: string;
  subject?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  actorId?: string | null;
  trigger?: 'person' | 'rule' | 'system';
  status?: DeliveryStatus;
  error?: string | null;
}

export async function recordDelivery(q: Tx | typeof db, r: DeliveryRecord): Promise<number> {
  let workspaceId = r.workspaceId ?? null;
  if (!workspaceId && r.projectId) workspaceId = (await q.select({ ws: schema.project.workspaceId }).from(schema.project).where(eq(schema.project.id, r.projectId)))[0]?.ws ?? null;
  const done = r.status && r.status !== 'queued';
  const [row] = await q
    .insert(schema.deliveryLog)
    .values({
      channel: r.channel,
      kind: r.kind.slice(0, 80),
      recipient: r.recipient.toLowerCase().slice(0, 320),
      subject: r.subject && deliverySubjects().value ? r.subject.slice(0, 200) : null,
      workspaceId,
      projectId: r.projectId ?? null,
      actorId: r.actorId ?? null,
      trigger: r.trigger ?? (r.actorId ? 'person' : 'system'),
      status: r.status ?? 'queued',
      error: r.error?.slice(0, 300) ?? null,
      attempts: done ? 1 : 0,
      doneAt: done ? new Date() : null,
    })
    .returning({ id: schema.deliveryLog.id });
  if (r.channel === 'mail' && SECURITY_MAILS.has(r.kind)) {
    await audit(q, { action: `mail.${r.kind}`, actorId: r.actorId ?? null, workspaceId, projectId: r.projectId ?? null, target: r.recipient.toLowerCase(), detail: { delivery: row!.id } });
  }
  return row!.id;
}

export async function settleDelivery(id: number, status: DeliveryStatus, error: string | null = null): Promise<void> {
  await db
    .update(schema.deliveryLog)
    .set({ status, error: error?.slice(0, 300) ?? null, attempts: sql`${schema.deliveryLog.attempts} + 1`, doneAt: status === 'failed' ? null : new Date() })
    .where(and(eq(schema.deliveryLog.id, id)));
}

export async function pruneDeliveries(days: number): Promise<void> {
  await db.delete(schema.deliveryLog).where(lt(schema.deliveryLog.at, new Date(Date.now() - days * 86_400_000)));
}

/** host of a webhook URL – the path of chat webhooks carries their secret and is never logged */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '?';
  }
};
