/*
 * ADR 0300: reading and exporting the delivery log. Instance admins see everything; workspace admins the entries of
 * their workspace; everyone the mails sent to their own address. Exports are recorded in the audit log.
 */
import { and, desc, eq, gte, like, lt, lte, sql, type SQL } from 'drizzle-orm';
import { DELIVERY_CHANNELS, DELIVERY_STATUSES, type DeliveryChannel, type DeliveryEntryDto, type DeliveryPageDto, type DeliveryStatus } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import { effectiveDeliveryDays } from '../../platform/deliveries.js';
import { requireAdminScope, requireWorkspace } from '../workspaces/policy.js';
import { apiOpenWorkspace } from '../policies/rules.js';

const { deliveryLog, workspace, project, user } = schema;

export interface DeliveryQuery {
  from?: string;
  to?: string;
  channel?: DeliveryChannel;
  status?: DeliveryStatus;
  recipient?: string;
  before?: number;
  limit: number;
}
export const parseChannel = (v: string | undefined) => ((DELIVERY_CHANNELS as readonly string[]).includes(v ?? '') ? (v as DeliveryChannel) : undefined);
export const parseStatus = (v: string | undefined) => ((DELIVERY_STATUSES as readonly string[]).includes(v ?? '') ? (v as DeliveryStatus) : undefined);
const escapeLike = (s: string) => s.replace(/[%_\\]/g, (m) => `\\${m}`);

type Scope = { workspaceId: string } | { recipient: string } | null;

function where(q: DeliveryQuery, scope: Scope): SQL | undefined {
  const parts: (SQL | undefined)[] = [];
  if (scope && 'workspaceId' in scope) parts.push(eq(deliveryLog.workspaceId, scope.workspaceId));
  if (scope && 'recipient' in scope) parts.push(eq(deliveryLog.recipient, scope.recipient), eq(deliveryLog.channel, 'mail'));
  if (q.from && !Number.isNaN(Date.parse(q.from))) parts.push(gte(deliveryLog.at, new Date(q.from)));
  if (q.to && !Number.isNaN(Date.parse(q.to))) parts.push(lte(deliveryLog.at, new Date(Date.parse(q.to) + (q.to.length === 10 ? 86_400_000 - 1 : 0))));
  if (q.channel) parts.push(eq(deliveryLog.channel, q.channel));
  if (q.status) parts.push(eq(deliveryLog.status, q.status));
  if (q.recipient) parts.push(like(deliveryLog.recipient, `%${escapeLike(q.recipient.toLowerCase())}%`));
  if (q.before) parts.push(lt(deliveryLog.id, q.before));
  return and(...parts);
}

async function rows(q: DeliveryQuery, scope: Scope): Promise<DeliveryEntryDto[]> {
  const r = await db
    .select({ e: deliveryLog, ws: workspace.name, pr: project.name, actor: user.email })
    .from(deliveryLog)
    .leftJoin(workspace, eq(workspace.id, deliveryLog.workspaceId))
    .leftJoin(project, eq(project.id, deliveryLog.projectId))
    .leftJoin(user, eq(user.id, deliveryLog.actorId))
    // ADR 0375: API access leaves out workspaces that switched it off (deliveries without workspace stay)
    .where(and(where(q, scope), apiOpenWorkspace(sql`coalesce(${deliveryLog.workspaceId}, '00000000-0000-0000-0000-000000000000'::uuid)`)))
    .orderBy(desc(deliveryLog.id))
    .limit(q.limit);
  return r.map(({ e, ws, pr, actor }) => ({
    id: e.id,
    at: e.at.toISOString(),
    channel: e.channel as DeliveryChannel,
    kind: e.kind,
    recipient: e.recipient,
    subject: e.subject,
    workspaceName: ws,
    projectName: pr,
    // own view: who triggered a mail to me stays visible only as kind of trigger, not as address
    actorEmail: scope && 'recipient' in scope ? null : actor,
    trigger: e.trigger as DeliveryEntryDto['trigger'],
    status: e.status as DeliveryStatus,
    error: e.error,
    attempts: e.attempts,
    doneAt: e.doneAt?.toISOString() ?? null,
  }));
}

async function scopeOf(actor: SessionUser, target: 'instance' | 'me' | { workspaceId: string }): Promise<Scope> {
  if (target === 'me') return { recipient: actor.email.toLowerCase() };
  if (target === 'instance') {
    requireAdminScope(actor, 'audit');
    return null;
  }
  await requireWorkspace(actor, target.workspaceId, 'admin');
  return target;
}

export async function page(actor: SessionUser, target: 'instance' | 'me' | { workspaceId: string }, q: DeliveryQuery): Promise<DeliveryPageDto> {
  const scope = await scopeOf(actor, target);
  const limit = Math.min(q.limit, 200);
  const items = await rows({ ...q, ...(target === 'me' ? { channel: undefined, recipient: undefined } : {}), limit: limit + 1 }, scope);
  const more = items.length > limit;
  const shown = more ? items.slice(0, -1) : items;
  return { items: shown, next: more ? shown.at(-1)!.id : null, retentionDays: effectiveDeliveryDays() };
}

const cell = (v: string | number | null | undefined) => {
  const x = String(v ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
  return /[";]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV (Excel, semicolon, BOM) or JSON lines – at most 100,000 rows; the export itself goes to the audit log */
export async function exportLog(actor: SessionUser, target: 'instance' | { workspaceId: string }, q: DeliveryQuery, format: 'csv' | 'json') {
  const scope = await scopeOf(actor, target);
  const items = await rows({ ...q, before: undefined, limit: 100_000 }, scope);
  await audit(db, { action: 'export.deliveries', actorId: actor.id, workspaceId: target === 'instance' ? null : target.workspaceId, detail: { format, rows: items.length, from: q.from ?? null, to: q.to ?? null, channel: q.channel ?? null, status: q.status ?? null } });
  if (format === 'json') return { type: 'application/x-ndjson; charset=utf-8', ext: 'jsonl', body: items.map((i) => JSON.stringify(i)).join('\n') + '\n' };
  const head = ['Zeit (UTC)', 'Kanal', 'Art', 'Empfänger', 'Betreff', 'Workspace', 'Projekt', 'Ausgelöst von', 'Auslöser', 'Status', 'Versuche', 'Fehler'];
  const lines = items.map((i) => [i.at, i.channel, i.kind, i.recipient, i.subject, i.workspaceName, i.projectName, i.actorEmail, i.trigger, i.status, i.attempts, i.error]);
  return { type: 'text/csv; charset=utf-8', ext: 'csv', body: '﻿' + [head, ...lines].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n' };
}
