/*
 * ADR 0281: reading and exporting the audit log. Instance admins see everything; workspace admins see the entries of
 * their workspace (access, rights, exports, deletions there) – never sign-ins of the instance or other workspaces.
 * Every export is itself recorded.
 */
import { and, desc, eq, gte, like, lt, lte, or, type SQL } from 'drizzle-orm';
import type { AuditEntryDto, AuditGroup, AuditPageDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import { effectiveAuditDays } from '../../platform/limits.js';
import { requireAdminScope, requireWorkspace } from '../workspaces/policy.js';

const { auditLog, workspace, project } = schema;

/** groups for filtering – by action prefix */
const GROUPS: Record<AuditGroup, RegExp> = {
  auth: /^(auth|mail)\./,
  approvals: /^approval\./,
  finance: /^(time\.(rate|billing)|budget\.)/,
  access: /^(access\.denied|member|invitation|team|project\.(member|guest|invitation|role|emergency|link)|area\.member|linkrole|people\.access|messenger\.access|external|share|calendar\.feed|api-token|scim-token|webhook)/,
  settings: /^(identity|instance|admin|appearance|user|automation|workspace\.(create|update))/,
  export: /^export\./,
  data: /^(project\.(create|workspace|purge|trash|untrash|duplicate)|workspace\.purge|task\.import|pages\.import|intake\.retention)/,
};
const PREFIXES: Record<AuditGroup, string[]> = {
  auth: ['auth.', 'mail.'],
  approvals: ['approval.'],
  finance: ['time.rate', 'time.billing', 'budget.'],
  access: ['access.denied', 'member.', 'invitation.', 'team', 'project.member', 'project.guest', 'project.invitation', 'project.role', 'project.emergency', 'project.link', 'area.member', 'linkrole.', 'people.access', 'messenger.access', 'external.', 'share.', 'calendar.feed', 'api-token.', 'scim-token.', 'webhook.'],
  settings: ['identity.', 'instance.', 'admin.', 'appearance.', 'user.', 'automation.', 'workspace.create', 'workspace.update'],
  export: ['export.'],
  data: ['project.create', 'project.workspace', 'project.purge', 'project.trash', 'project.untrash', 'project.duplicate', 'workspace.purge', 'task.import', 'pages.import', 'intake.retention'],
};
export const groupOf = (action: string): AuditGroup | null => (Object.keys(GROUPS) as AuditGroup[]).find((g) => GROUPS[g].test(action)) ?? null;

export interface AuditQuery {
  projectId?: string;
  from?: string;
  to?: string;
  group?: AuditGroup;
  actor?: string;
  before?: number;
  limit: number;
}

function where(q: AuditQuery, workspaceId: string | null): SQL | undefined {
  const parts: (SQL | undefined)[] = [];
  if (q.projectId) parts.push(eq(auditLog.projectId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(q.projectId) ? q.projectId : '00000000-0000-0000-0000-000000000000'));
  if (workspaceId) parts.push(eq(auditLog.workspaceId, workspaceId));
  if (q.from && !Number.isNaN(Date.parse(q.from))) parts.push(gte(auditLog.at, new Date(q.from)));
  if (q.to && !Number.isNaN(Date.parse(q.to))) parts.push(lte(auditLog.at, new Date(Date.parse(q.to) + (q.to.length === 10 ? 86_400_000 - 1 : 0))));
  if (q.group) parts.push(or(...PREFIXES[q.group].map((p) => like(auditLog.action, `${p}%`))));
  if (q.actor) parts.push(like(auditLog.actorEmail, `%${q.actor.toLowerCase().replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
  if (q.before) parts.push(lt(auditLog.id, q.before));
  return and(...parts);
}

async function rows(q: AuditQuery, workspaceId: string | null): Promise<AuditEntryDto[]> {
  const r = await db
    .select({ e: auditLog, ws: workspace.name, pr: project.name })
    .from(auditLog)
    .leftJoin(workspace, eq(workspace.id, auditLog.workspaceId))
    .leftJoin(project, eq(project.id, auditLog.projectId))
    .where(where(q, workspaceId))
    .orderBy(desc(auditLog.id))
    .limit(q.limit);
  return r.map(({ e, ws, pr }) => ({ ...e, at: e.at.toISOString(), workspaceName: ws, projectName: pr }));
}

async function scope(actor: SessionUser, workspaceId: string | null) {
  if (workspaceId) await requireWorkspace(actor, workspaceId, 'admin');
  else requireAdminScope(actor, 'audit');
}

export async function page(actor: SessionUser, workspaceId: string | null, q: AuditQuery): Promise<AuditPageDto> {
  await scope(actor, workspaceId);
  const items = await rows({ ...q, limit: Math.min(q.limit, 200) + 1 }, workspaceId);
  const more = items.length > Math.min(q.limit, 200);
  const shown = more ? items.slice(0, -1) : items;
  return { items: shown, next: more ? shown.at(-1)!.id : null, retentionDays: effectiveAuditDays() };
}

const cell = (v: string | null | undefined) => {
  const x = (v ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
  return /[";]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV (Excel, semicolon, BOM) or JSON lines – at most 100,000 rows per export */
export async function exportLog(actor: SessionUser, workspaceId: string | null, q: AuditQuery, format: 'csv' | 'json') {
  await scope(actor, workspaceId);
  const items = await rows({ ...q, before: undefined, limit: 100_000 }, workspaceId);
  await audit(db, { action: 'export.audit', actorId: actor.id, workspaceId, detail: { format, rows: items.length, from: q.from ?? null, to: q.to ?? null, group: q.group ?? null } });
  if (format === 'json') return { type: 'application/x-ndjson; charset=utf-8', ext: 'jsonl', body: items.map((i) => JSON.stringify(i)).join('\n') + '\n' };
  const head = ['Zeit (UTC)', 'Aktion', 'Bereich', 'Person', 'Workspace', 'Projekt', 'Ziel', 'Kanal', 'IP', 'Details'];
  const lines = items.map((i) => [i.at, i.action, groupOf(i.action) ?? '', i.actorEmail, i.workspaceName, i.projectName, i.target, i.via, i.ip, i.detail ? JSON.stringify(i.detail) : '']);
  return { type: 'text/csv; charset=utf-8', ext: 'csv', body: '﻿' + [head, ...lines].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n' };
}
