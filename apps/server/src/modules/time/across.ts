/*
 * F12 (ADR 0288): time across projects.
 * - Billing data per project (customer, cost centre, billable) – kept by the project lead in the project settings.
 * - "My times": a person's own entries of all projects for a week, submitting all drafts at once.
 * - Evaluation across projects: hours by customer, cost centre, project, person or activity, separated by draft,
 *   submitted and released (part of a current report). Scope follows the island principle: the projects a person
 *   leads – or all projects of the workspace with the grant "evaluate times" from the workspace administration.
 *   Never task titles or notes; CSV export is audited.
 */
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { apiOpenWorkspace } from '../policies/rules.js';
import { QUOTA_ALERT_DEFAULT, type MyTimeDto, type TimeBillingDto, type TimeEvaluationDto, type TimeEvaluationRow, type TimeQuotaRow, type TimeQuotasDto, type TimeReportGroup, type TimeViewerDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesTask } from '../access/service.js';
import { requireWorkspace } from '../workspaces/policy.js';
import type { TimeCtx } from './service.js';

const { timeEntry, timeViewer, project, projectMember, task, user } = schema;
const MAX_DAYS = 400;

function range(from: string | undefined, to: string | undefined, maxDays = MAX_DAYS) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!from || !to || !re.test(from) || !re.test(to) || from > to) throw badRequest('Zeitraum ungültig.');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > maxDays) throw badRequest('Zeitraum zu lang.');
  return { from, to };
}

/* ---------- billing data ---------- */

export function billingOf(settings: { billing?: Partial<TimeBillingDto> | null } | null | undefined): TimeBillingDto {
  const b = settings?.billing;
  return { customer: b?.customer ?? null, costCenter: b?.costCenter ?? null, billable: b?.billable ?? false, quotaHours: b?.quotaHours ?? null, quotaAlert: b?.quotaAlert ?? QUOTA_ALERT_DEFAULT };
}

export async function getBilling(ctx: TimeCtx): Promise<TimeBillingDto> {
  const [p] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, ctx.projectId));
  return billingOf(p?.settings);
}

export async function setBilling(ctx: TimeCtx, input: { opId: string; customer: string | null; costCenter: string | null; billable: boolean; quotaHours?: number | null; quotaAlert?: number }) {
  if (ctx.role !== 'lead') throw forbidden('Kunde und Kostenstelle pflegt die Projektleitung.');
  const [cur] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, ctx.projectId));
  const before = billingOf(cur?.settings);
  // ADR 0344: the quota is kept unless sent; the warning marker of the month stays with it
  const value: TimeBillingDto & { quotaNotified?: unknown } = {
    customer: input.customer || null,
    costCenter: input.costCenter || null,
    billable: input.billable,
    quotaHours: input.quotaHours !== undefined ? input.quotaHours : before.quotaHours,
    quotaAlert: input.quotaAlert ?? before.quotaAlert,
    // a changed quota warns afresh
    ...(cur?.settings?.billing?.quotaNotified && (input.quotaHours === undefined || input.quotaHours === before.quotaHours) ? { quotaNotified: cur.settings.billing.quotaNotified } : {}),
  };
  return runOperation<TimeBillingDto>({ scope: ctx.projectId, actorId: ctx.actor.id, opId: input.opId, kind: 'time.billing', request: value }, 200, async (tx) => {
    await tx.update(project).set({ settings: sql`jsonb_set(${project.settings}, '{billing}', ${JSON.stringify(value)}::jsonb)`, version: sql`${project.version} + 1` }).where(eq(project.id, ctx.projectId));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'time.changed', actorId: ctx.actor.id, opId: input.opId, entityId: ctx.projectId, payload: { id: ctx.projectId } });
    return billingOf({ billing: value });
  });
}

/** Known customers and cost centres in a workspace (suggestions for project leads and evaluators) */
async function billingValues(q: Tx | typeof db, workspaceId: string) {
  const rows = (await q.execute(sql`
    select distinct settings->'billing'->>'customer' as customer, settings->'billing'->>'costCenter' as cost
    from project where workspace_id = ${workspaceId} and trashed_at is null and settings ? 'billing'`)) as unknown as { customer: string | null; cost: string | null }[];
  const sort = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'de'));
  return { customers: sort(rows.map((r) => r.customer)), costCenters: sort(rows.map((r) => r.cost)) };
}

export async function billingSuggestions(ctx: TimeCtx) {
  return billingValues(db, ctx.workspaceId);
}

/* ---------- my times ---------- */

export async function myTime(actor: SessionUser, q: { from?: string; to?: string }): Promise<MyTimeDto> {
  const { from, to } = range(q.from, q.to, 62);
  const rows = await db
    .select({ e: timeEntry, projectName: project.name, projectKey: project.key, role: projectMember.role })
    .from(timeEntry)
    .innerJoin(project, eq(project.id, timeEntry.projectId))
    .leftJoin(projectMember, and(eq(projectMember.projectId, timeEntry.projectId), eq(projectMember.userId, actor.id)))
    .where(and(eq(timeEntry.userId, actor.id), gte(timeEntry.day, from), lte(timeEntry.day, to), apiOpenWorkspace(project.workspaceId)))
    .orderBy(asc(timeEntry.day), asc(timeEntry.createdAt));
  // task titles only where the person still sees the task today
  const titles = new Map<string, string>();
  const byProject = new Map<string, string[]>();
  for (const r of rows) if (r.e.taskId && r.role && r.role !== 'guest') byProject.set(r.e.projectId, [...(byProject.get(r.e.projectId) ?? []), r.e.taskId]);
  for (const [pid, ids] of byProject) {
    const role = rows.find((r) => r.e.projectId === pid)!.role!;
    const access = await accessFor(db, pid, actor.id, role);
    for (const t of await db.select({ id: task.id, title: task.title, areaId: task.areaId }).from(task).where(and(eq(task.projectId, pid), inArray(task.id, ids))))
      if (seesTask(access, { id: t.id, areaId: t.areaId })) titles.set(t.id, t.title);
  }
  const days: Record<string, number> = {};
  let draft = 0;
  let submitted = 0;
  const entries = rows.map(({ e, projectName, projectKey, role }) => {
    days[e.day] = (days[e.day] ?? 0) + e.minutes;
    if (e.state === 'draft') draft += e.minutes;
    else submitted += e.minutes;
    const title = e.taskId ? titles.get(e.taskId) ?? null : null;
    return {
      id: e.id,
      projectId: e.projectId,
      projectName,
      projectKey,
      userId: e.userId,
      userName: actor.name,
      day: e.day,
      minutes: e.minutes,
      taskId: title ? e.taskId : null,
      taskTitle: title ?? (e.taskLabel ? `${e.taskLabel} (verschoben)` : null),
      activity: e.activity,
      note: e.note,
      state: e.state as 'draft' | 'submitted',
      corrections: 0,
      version: e.version,
      canEdit: !!role && role !== 'guest',
    };
  });
  return { from, to, entries, days, draftMinutes: draft, submittedMinutes: submitted };
}

export async function submitMyWeek(actor: SessionUser, input: { opId: string; from: string; to: string }) {
  const { from, to } = range(input.from, input.to, 62);
  return runOperation<{ count: number; projects: number }>({ scope: actor.id, actorId: actor.id, opId: input.opId, kind: 'time.submit.week', request: { from, to } }, 200, async (tx) => {
    // only projects the person still belongs to (not as guest) – like submitting in each project
    const rows = (await tx.execute(sql`
      update time_entry e set state = 'submitted', version = e.version + 1, updated_at = now()
      from project_member m
      where m.project_id = e.project_id and m.user_id = ${actor.id} and m.role <> 'guest'
        and e.user_id = ${actor.id} and e.state = 'draft' and e.day between ${from} and ${to}
      returning e.id::text as id, e.project_id::text as project, e.workspace_id::text as ws`)) as unknown as { id: string; project: string; ws: string }[];
    const projects = new Map(rows.map((r) => [r.project, r]));
    for (const r of projects.values()) await emitEvent(tx, { scope: { type: 'project', id: r.project }, workspaceId: r.ws, type: 'time.changed', actorId: actor.id, opId: input.opId, entityId: r.id, payload: { id: r.id } });
    return { count: rows.length, projects: projects.size };
  });
}

/* ---------- evaluation across projects ---------- */

export async function scopeOf(actor: SessionUser, workspaceId: string): Promise<{ scope: 'workspace' | 'lead'; projectIds: string[] }> {
  const { role } = await requireWorkspace(actor, workspaceId);
  if (role === 'guest') throw notFound();
  const [grant] = await db.select().from(timeViewer).where(and(eq(timeViewer.workspaceId, workspaceId), eq(timeViewer.userId, actor.id)));
  if (grant) {
    const all = await db.select({ id: project.id }).from(project).where(and(eq(project.workspaceId, workspaceId), sql`${project.trashedAt} is null`));
    return { scope: 'workspace', projectIds: all.map((p) => p.id) };
  }
  const led = await db
    .select({ id: project.id })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .where(and(eq(projectMember.userId, actor.id), eq(projectMember.role, 'lead'), eq(project.workspaceId, workspaceId), sql`${project.trashedAt} is null`));
  return { scope: 'lead', projectIds: led.map((p) => p.id) };
}

interface Line {
  day: string;
  projectId: string;
  projectName: string;
  projectKey: string;
  customer: string | null;
  costCenter: string | null;
  billable: boolean;
  userId: string;
  userName: string | null;
  activity: string | null;
  minutes: number;
  state: 'draft' | 'submitted' | 'released';
}

export async function lines(projectIds: string[], from: string, to: string): Promise<Line[]> {
  if (!projectIds.length) return [];
  const ids = sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = (await db.execute(sql`
    with current_reports as (
      select r.snapshot from time_report r
      where r.project_id in (${ids}) and not exists (select 1 from time_report n where n.supersedes_id = r.id)
    ), released as (
      select distinct (x->>'id')::uuid as id from current_reports c, jsonb_array_elements(c.snapshot->'entries') x
    )
    select e.day::text as day, e.project_id::text as project_id, p.name as project_name, p.key as project_key,
      p.settings->'billing'->>'customer' as customer, p.settings->'billing'->>'costCenter' as cost_center,
      coalesce((p.settings->'billing'->>'billable')::boolean, false) as billable,
      e.user_id as user_id, u.name as user_name, e.activity, e.minutes,
      case when e.state = 'draft' then 'draft' when e.id in (select id from released) then 'released' else 'submitted' end as state
    from time_entry e
    join project p on p.id = e.project_id
    left join "user" u on u.id = e.user_id
    where e.project_id in (${ids}) and e.day between ${from} and ${to}
    order by e.day, p.name, u.name`)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    day: String(r.day),
    projectId: String(r.project_id),
    projectName: String(r.project_name),
    projectKey: String(r.project_key),
    customer: (r.customer as string | null) ?? null,
    costCenter: (r.cost_center as string | null) ?? null,
    billable: !!r.billable,
    userId: String(r.user_id),
    userName: (r.user_name as string | null) ?? null,
    activity: (r.activity as string | null) ?? null,
    minutes: Number(r.minutes),
    state: r.state as Line['state'],
  }));
}

const NONE = '—';
function keyOf(l: Line, group: TimeReportGroup): [string, string] {
  switch (group) {
    case 'customer':
      return [l.customer ?? '', l.customer ?? NONE];
    case 'costCenter':
      return [l.costCenter ?? '', l.costCenter ?? NONE];
    case 'project':
      return [l.projectId, `${l.projectKey} · ${l.projectName}`];
    case 'person':
      return [l.userId, l.userName ?? NONE];
    case 'activity':
      return [l.activity ?? '', l.activity ?? NONE];
  }
}

const empty = (key: string, label: string): TimeEvaluationRow => ({ key, label, draftMinutes: 0, submittedMinutes: 0, releasedMinutes: 0, billableMinutes: 0 });
function add(row: TimeEvaluationRow, l: Line) {
  if (l.state === 'draft') row.draftMinutes += l.minutes;
  else row.submittedMinutes += l.minutes;
  if (l.state === 'released') row.releasedMinutes += l.minutes;
  if (l.billable && l.state !== 'draft') row.billableMinutes += l.minutes;
}

export interface EvaluationQuery {
  from?: string;
  to?: string;
  group?: string;
  customer?: string;
  costCenter?: string;
  state?: string;
}

async function filtered(actor: SessionUser, workspaceId: string, q: EvaluationQuery) {
  const { from, to } = range(q.from, q.to);
  const group = (['customer', 'costCenter', 'project', 'person', 'activity'].includes(q.group ?? '') ? q.group : 'project') as TimeReportGroup;
  const s = await scopeOf(actor, workspaceId);
  let ls = await lines(s.projectIds, from, to);
  if (q.customer) ls = ls.filter((l) => (l.customer ?? '') === (q.customer === NONE ? '' : q.customer));
  if (q.costCenter) ls = ls.filter((l) => (l.costCenter ?? '') === (q.costCenter === NONE ? '' : q.costCenter));
  if (q.state === 'submitted') ls = ls.filter((l) => l.state !== 'draft');
  if (q.state === 'released') ls = ls.filter((l) => l.state === 'released');
  return { from, to, group, ...s, lines: ls };
}

export async function evaluate(actor: SessionUser, workspaceId: string, q: EvaluationQuery): Promise<TimeEvaluationDto> {
  const f = await filtered(actor, workspaceId, q);
  const m = new Map<string, TimeEvaluationRow>();
  const total = empty('', '');
  for (const l of f.lines) {
    const [key, label] = keyOf(l, f.group);
    const row = m.get(key) ?? empty(key, label);
    add(row, l);
    add(total, l);
    m.set(key, row);
  }
  const rows = [...m.values()].sort((a, b) => b.draftMinutes + b.submittedMinutes - (a.draftMinutes + a.submittedMinutes) || a.label.localeCompare(b.label, 'de'));
  const values = await billingValues(db, workspaceId);
  return { scope: f.scope, from: f.from, to: f.to, group: f.group, projects: f.projectIds.length, rows, total, ...values };
}

const STATE_DE = { draft: 'Entwurf', submitted: 'eingereicht', released: 'freigegeben' } as const;
const STATE_EN = { draft: 'draft', submitted: 'submitted', released: 'released' } as const;

/** CSV for spreadsheets (semicolon, decimal comma for German) – one line per entry, without task titles or notes */
export async function evaluationCsv(actor: SessionUser, workspaceId: string, q: EvaluationQuery, lang: 'de' | 'en'): Promise<string> {
  const f = await filtered(actor, workspaceId, q);
  const de = lang === 'de';
  const sep = de ? ';' : ',';
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    const formula = /^[=+\-@]/.test(s);
    return formula || s.includes(sep) || /["\n\r]/.test(s) ? `"${(formula ? "'" : '') + s.replaceAll('"', '""')}"` : s;
  };
  const head = de
    ? ['Tag', 'Projekt', 'Kürzel', 'Kunde', 'Kostenstelle', 'Abrechenbar', 'Person', 'Tätigkeit', 'Minuten', 'Stunden', 'Stand']
    : ['Day', 'Project', 'Key', 'Customer', 'Cost centre', 'Billable', 'Person', 'Activity', 'Minutes', 'Hours', 'State'];
  const out = [head.join(sep)];
  for (const l of f.lines) {
    const hours = (l.minutes / 60).toFixed(2);
    out.push([l.day, l.projectName, l.projectKey, l.customer, l.costCenter, de ? (l.billable ? 'ja' : 'nein') : l.billable ? 'yes' : 'no', l.userName, l.activity, l.minutes, de ? hours.replace('.', ',') : hours, (de ? STATE_DE : STATE_EN)[l.state]].map(cell).join(sep));
  }
  await audit(db, { action: 'export.time', actorId: actor.id, workspaceId, detail: { from: f.from, to: f.to, scope: f.scope, rows: f.lines.length } });
  return '﻿' + out.join('\r\n') + '\r\n';
}

/* ---------- grant "evaluate times" ---------- */

export async function viewers(actor: SessionUser, workspaceId: string): Promise<TimeViewerDto[]> {
  await requireWorkspace(actor, workspaceId, 'admin');
  const rows = await db
    .select({ userId: timeViewer.userId, name: user.name, email: user.email, grantedAt: timeViewer.grantedAt, grantedBy: timeViewer.grantedBy })
    .from(timeViewer)
    .innerJoin(user, eq(user.id, timeViewer.userId))
    .where(eq(timeViewer.workspaceId, workspaceId))
    .orderBy(asc(user.name));
  const by = new Map((await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, rows.map((r) => r.grantedBy).filter((x): x is string => !!x).concat(['-'])))).map((u) => [u.id, u.name]));
  return rows.map((r) => ({ userId: r.userId, name: r.name, email: r.email, grantedAt: r.grantedAt.toISOString(), grantedBy: r.grantedBy ? by.get(r.grantedBy) ?? null : null }));
}

export async function setViewer(actor: SessionUser, workspaceId: string, userId: string, on: boolean, opId: string) {
  await requireWorkspace(actor, workspaceId, 'admin');
  return runOperation<{ items: TimeViewerDto[] }>({ scope: workspaceId, actorId: actor.id, opId, kind: on ? 'workspace.time-viewer.grant' : 'workspace.time-viewer.revoke', request: { userId } }, 200, async (tx) => {
    if (on) {
      const [m] = await tx.select({ role: schema.workspaceMember.role, suspended: schema.workspaceMember.suspended }).from(schema.workspaceMember).where(and(eq(schema.workspaceMember.workspaceId, workspaceId), eq(schema.workspaceMember.userId, userId)));
      if (!m || m.suspended || m.role === 'guest') throw badRequest('Nur aktive Mitglieder der Arbeitsgruppe können Zeiten auswerten.');
      await tx.insert(timeViewer).values({ workspaceId, userId, grantedBy: actor.id }).onConflictDoNothing();
    } else await tx.delete(timeViewer).where(and(eq(timeViewer.workspaceId, workspaceId), eq(timeViewer.userId, userId)));
    return { items: [] };
  }).then(async (r) => ({ ...r, body: { items: await viewers(actor, workspaceId) } }));
}
