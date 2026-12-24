/*
 * F10 (ADR 0293): Jira – connection in the instance administration, links between tasks and Jira issues (summary and
 * status cached, refreshed when shown), and importing a Jira project into a Werft project via the API (same import
 * path as files: statuses by name, labels, people only after explicit mapping) with each task linked to its issue.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { JiraConfigDto, JiraImportPreviewDto, JiraImportResultDto, JiraLinkDto, TaskJiraDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { stageOf, type Access } from '../access/service.js';
import { getInstance } from '../administration/repository.js';
import { seal, unseal } from '../administration/vault.js';
import { importPlanTx } from '../taskimport/service.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { applyJira, browseUrl, category, isCloud, jiraConn, jiraGet, normalizeBase, parseKey, plainDescription, type JiraConn, type JiraIssue } from './client.js';

const { taskJiraLink, task, projectMember, user } = schema;
const STALE_MS = 10 * 60_000;
export const IMPORT_LIMIT = 1000;

/* ---------- connection ---------- */

export async function configDto(actor: SessionUser): Promise<JiraConfigDto> {
  requireInstanceAdmin(actor);
  const j = (await getInstance())?.jira ?? null;
  return { configured: !!j, baseUrl: j?.baseUrl ?? null, auth: j?.auth ?? null, email: j?.email ?? null, hasToken: !!j, setAt: j?.setAt ?? null, kind: j ? (isCloud(j.baseUrl) ? 'cloud' : 'server') : null };
}

async function saveConfig(actor: SessionUser, opId: string, value: NonNullable<Awaited<ReturnType<typeof getInstance>>>['jira'], kind: string) {
  await runOperation({ scope: 'instance', actorId: actor.id, opId, kind, request: value ? { baseUrl: value.baseUrl, auth: value.auth, email: value.email } : { removed: true } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx.insert(schema.instanceSettings).values({ id: 'instance', name: row?.name ?? config.instanceName, jira: value }).onConflictDoUpdate({ target: schema.instanceSettings.id, set: { jira: value } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return {};
  }, () => ({}));
  applyJira(value);
}

/** Save after a successful test call (`/myself`) – wrong credentials are never stored */
export async function setConfig(actor: SessionUser, input: { opId: string; baseUrl: string; auth: 'basic' | 'bearer'; email?: string | null; token?: string | null }) {
  requireInstanceAdmin(actor);
  const baseUrl = normalizeBase(input.baseUrl);
  const saved = (await getInstance())?.jira ?? null;
  const token = input.token ?? (saved && saved.baseUrl === baseUrl ? unseal<string>(saved.tokenSealed) : null);
  if (!token) throw badRequest('Bitte das API-Token angeben.');
  if (input.auth === 'basic' && !input.email) throw badRequest('Für Jira Cloud bitte die E-Mail-Adresse des Kontos angeben.');
  const c: JiraConn = { baseUrl, auth: input.auth, email: input.auth === 'basic' ? (input.email ?? null) : null, token };
  await jiraGet<{ accountId?: string; name?: string }>('/myself', c);
  await saveConfig(actor, input.opId, { baseUrl, auth: c.auth, email: c.email, tokenSealed: seal(token), setAt: new Date().toISOString() }, 'instance.integration.jira');
  return configDto(actor);
}

export async function removeConfig(actor: SessionUser, opId: string) {
  requireInstanceAdmin(actor);
  await saveConfig(actor, opId, null, 'instance.integration.jira.remove');
  return configDto(actor);
}

/* ---------- left-hand left ---------- */

export interface JiraCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
const mayEdit = (ctx: JiraCtx) => ctx.role !== 'guest' && stageOf(ctx.access) === 'edit';
const sees = (ctx: JiraCtx) => ctx.role !== 'guest' && !!jiraConn();
type Row = typeof taskJiraLink.$inferSelect;
const dtoOf = (r: Row): JiraLinkDto => ({ key: r.key, summary: r.summary, status: r.status, category: r.category, url: browseUrl(r.key), fetchedAt: r.fetchedAt?.toISOString() ?? null, stale: !!r.failedAt && (!r.fetchedAt || r.failedAt > r.fetchedAt) });

async function refresh(rows: Row[]) {
  // a failed refresh is not retried for a while – an unreachable Jira must not slow down opening tasks
  const due = rows.filter((r) => (!r.fetchedAt || Date.now() - r.fetchedAt.getTime() > STALE_MS) && (!r.failedAt || Date.now() - r.failedAt.getTime() > STALE_MS)).slice(0, 20);
  await Promise.all(
    due.map(async (r) => {
      try {
        const i = await jiraGet<JiraIssue>(`/issue/${encodeURIComponent(r.key)}?fields=summary,status`, undefined, 5_000);
        const set = { summary: i.fields.summary?.slice(0, 500) ?? null, status: i.fields.status?.name ?? null, category: category(i), fetchedAt: new Date(), failedAt: null };
        await db.update(taskJiraLink).set(set).where(and(eq(taskJiraLink.taskId, r.taskId), eq(taskJiraLink.key, r.key)));
        Object.assign(r, set);
      } catch {
        const failedAt = new Date();
        await db.update(taskJiraLink).set({ failedAt }).where(and(eq(taskJiraLink.taskId, r.taskId), eq(taskJiraLink.key, r.key)));
        r.failedAt = failedAt;
      }
    }),
  );
}

export async function links(ctx: JiraCtx, taskId: string): Promise<TaskJiraDto> {
  if (!sees(ctx)) return { enabled: false, canEdit: false, items: [] };
  const rows = await db.select().from(taskJiraLink).where(eq(taskJiraLink.taskId, taskId)).orderBy(asc(taskJiraLink.createdAt));
  await refresh(rows);
  return { enabled: true, canEdit: mayEdit(ctx), items: rows.map(dtoOf) };
}

async function areaOf(q: Tx, taskId: string, projectId: string) {
  const [t] = await q.select({ areaId: task.areaId }).from(task).where(and(eq(task.id, taskId), eq(task.projectId, projectId)));
  if (!t) throw notFound();
  return t.areaId;
}
const emit = (tx: Tx, ctx: JiraCtx, opId: string, taskId: string, area: string | null) =>
  emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'task.jira', actorId: ctx.actor.id, opId, entityId: taskId, area, task: taskId, payload: { id: taskId } });

export async function addLink(ctx: JiraCtx, taskId: string, input: { opId: string; key: string }) {
  if (!sees(ctx)) throw notFound();
  if (!mayEdit(ctx)) throw forbidden('Jira-Verknüpfungen pflegt, wer die Aufgabe bearbeiten darf.');
  const key = parseKey(input.key);
  if (!key) throw badRequest('Bitte einen Jira-Schlüssel (z. B. WEB-12) oder einen Link auf ein Ticket angeben.');
  const issue = await jiraGet<JiraIssue>(`/issue/${encodeURIComponent(key)}?fields=summary,status`);
  return runOperation<TaskJiraDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.jira.link', request: { taskId, key } }, 201, async (tx) => {
    const area = await areaOf(tx, taskId, ctx.projectId);
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(taskJiraLink).where(eq(taskJiraLink.taskId, taskId));
    if ((n?.n ?? 0) >= 20) throw badRequest('Höchstens 20 Jira-Verknüpfungen je Aufgabe.');
    await tx
      .insert(taskJiraLink)
      .values({ taskId, key: issue.key, workspaceId: ctx.workspaceId, projectId: ctx.projectId, summary: issue.fields.summary?.slice(0, 500) ?? null, status: issue.fields.status?.name ?? null, category: category(issue), fetchedAt: new Date(), createdBy: ctx.actor.id })
      .onConflictDoNothing();
    await emit(tx, ctx, input.opId, taskId, area);
    return { enabled: true, canEdit: true, items: [] };
  }).then(async (r) => ({ ...r, body: await links(ctx, taskId) }));
}

export async function removeLink(ctx: JiraCtx, taskId: string, key: string, opId: string) {
  if (!sees(ctx)) throw notFound();
  if (!mayEdit(ctx)) throw forbidden('Jira-Verknüpfungen pflegt, wer die Aufgabe bearbeiten darf.');
  return runOperation<TaskJiraDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.jira.unlink', request: { taskId, key } }, 200, async (tx) => {
    const area = await areaOf(tx, taskId, ctx.projectId);
    await tx.delete(taskJiraLink).where(and(eq(taskJiraLink.taskId, taskId), eq(taskJiraLink.key, key.toUpperCase())));
    await emit(tx, ctx, opId, taskId, area);
    return { enabled: true, canEdit: true, items: [] };
  }).then(async (r) => ({ ...r, body: await links(ctx, taskId) }));
}

/* ---------- import ---------- */

async function searchIssues(projectKey: string, includeDone: boolean): Promise<{ issues: JiraIssue[]; more: boolean }> {
  const c = jiraConn();
  if (!c) throw notFound();
  const jql = `project = "${projectKey}"${includeDone ? '' : ' AND statusCategory != Done'} ORDER BY created ASC`;
  const fields = 'summary,description,status,assignee,duedate,priority,labels';
  const issues: JiraIssue[] = [];
  if (isCloud(c.baseUrl)) {
    let token: string | undefined;
    do {
      const r = await jiraGet<{ issues: JiraIssue[]; nextPageToken?: string }>(`/search/jql?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=100${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`);
      issues.push(...r.issues);
      token = r.nextPageToken;
    } while (token && issues.length <= IMPORT_LIMIT);
  } else {
    for (let at = 0; issues.length <= IMPORT_LIMIT; ) {
      const r = await jiraGet<{ issues: JiraIssue[]; total: number }>(`/search?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=100&startAt=${at}`);
      issues.push(...r.issues);
      at += r.issues.length;
      if (!r.issues.length || at >= r.total) break;
    }
  }
  return { issues: issues.slice(0, IMPORT_LIMIT), more: issues.length > IMPORT_LIMIT };
}

const personKey = (a: NonNullable<JiraIssue['fields']['assignee']>) => (a.accountId ?? a.key ?? a.name ?? a.displayName ?? '').slice(0, 64);

async function suggestions(projectId: string, people: { name: string; email: string | null }[]) {
  const members = await db.select({ id: user.id, name: user.name, email: user.email, role: projectMember.role }).from(projectMember).innerJoin(user, eq(user.id, projectMember.userId)).where(eq(projectMember.projectId, projectId));
  const own = members.filter((m) => m.role !== 'guest');
  return people.map((p) => own.find((m) => (p.email && m.email.toLowerCase() === p.email.toLowerCase()) || m.name.trim().toLowerCase() === p.name.trim().toLowerCase())?.id ?? null);
}

export async function previewImport(ctx: JiraCtx, q: { projectKey?: string; includeDone?: boolean }): Promise<JiraImportPreviewDto> {
  if (ctx.role !== 'lead') throw forbidden('Aus Jira importiert die Projektleitung.');
  if (!jiraConn()) throw notFound();
  const projectKey = (q.projectKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(projectKey)) throw badRequest('Bitte den Schlüssel des Jira-Projekts angeben (z. B. WEB).');
  const proj = await jiraGet<{ key: string; name: string }>(`/project/${encodeURIComponent(projectKey)}`);
  const { issues, more } = await searchIssues(projectKey, !!q.includeDone);
  const statuses = new Map<string, { name: string; category: 'new' | 'indeterminate' | 'done'; count: number }>();
  const people = new Map<string, { key: string; name: string; email: string | null; count: number }>();
  const labels = new Set<string>();
  for (const i of issues) {
    const s = i.fields.status?.name ?? '—';
    const st = statuses.get(s) ?? { name: s, category: category(i), count: 0 };
    st.count++;
    statuses.set(s, st);
    for (const l of i.fields.labels ?? []) labels.add(l);
    const a = i.fields.assignee;
    if (a) {
      const k = personKey(a);
      const p = people.get(k) ?? { key: k, name: a.displayName ?? k, email: a.emailAddress ?? null, count: 0 };
      p.count++;
      people.set(k, p);
    }
  }
  const ps = [...people.values()].sort((a, b) => b.count - a.count).slice(0, 100);
  const sug = await suggestions(ctx.projectId, ps);
  return { project: { key: proj.key, name: proj.name }, total: issues.length + (more ? 1 : 0), limit: IMPORT_LIMIT, statuses: [...statuses.values()], labels: Math.min(labels.size, 50), people: ps.map((p, i) => ({ ...p, suggestedUserId: sug[i] ?? null })) };
}

const PRIORITY: Record<string, number> = { highest: 1, high: 1, medium: 2, low: 3, lowest: 3, blocker: 1, critical: 1, major: 2, minor: 3, trivial: 3 };
const LABEL_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#4b5563'];

export async function runImport(ctx: JiraCtx, input: { opId: string; projectKey: string; includeDone: boolean; listId?: string; memberMap: Record<string, string | null> }): Promise<{ status: 201 | 200; body: JiraImportResultDto }> {
  if (ctx.role !== 'lead') throw forbidden('Aus Jira importiert die Projektleitung.');
  if (!jiraConn()) throw notFound();
  const projectKey = input.projectKey.toUpperCase();
  const { issues } = await searchIssues(projectKey, input.includeDone);
  if (!issues.length) throw badRequest('In diesem Jira-Projekt gibt es nichts zu importieren.');
  const labelCount = new Map<string, number>();
  for (const i of issues) for (const l of i.fields.labels ?? []) labelCount.set(l, (labelCount.get(l) ?? 0) + 1);
  const topLabels = [...labelCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([l]) => l);
  const labelKey = new Map(topLabels.map((l, i) => [l, `l${i}`]));
  const statusNames = [...new Set(issues.map((i) => i.fields.status?.name ?? '—'))].slice(0, 50);
  const colKey = new Map(statusNames.map((s, i) => [s, `c${i}`]));
  const people = new Map<string, string>();
  for (const i of issues) if (i.fields.assignee) people.set(personKey(i.fields.assignee), i.fields.assignee.displayName ?? personKey(i.fields.assignee));
  const members = [...people.entries()].slice(0, 100).map(([key, name]) => ({ key, name: name.slice(0, 200) || key }));
  const memberKeys = new Set(members.map((m) => m.key));
  const plan = {
    columns: statusNames.map((s) => ({ key: colKey.get(s)!, title: s.slice(0, 200) })),
    labels: topLabels.map((l, i) => ({ key: labelKey.get(l)!, name: l.slice(0, 40), color: LABEL_COLORS[i % LABEL_COLORS.length]! })),
    members,
    tasks: issues.map((i) => {
      const a = i.fields.assignee ? personKey(i.fields.assignee) : null;
      return {
        key: i.key,
        columnKey: colKey.get(i.fields.status?.name ?? '—') ?? 'c0',
        title: `${i.fields.summary ?? i.key}`.trim().slice(0, 500) || i.key,
        description: [plainDescription(i.fields.description), `Jira: ${i.key}`].filter(Boolean).join('\n\n'),
        labelKeys: (i.fields.labels ?? []).map((l) => labelKey.get(l)).filter((x): x is string => !!x).slice(0, 20),
        memberKeys: a && memberKeys.has(a) ? [a] : [],
        dueDate: i.fields.duedate && /^\d{4}-\d{2}-\d{2}$/.test(i.fields.duedate) ? i.fields.duedate : null,
        startDate: null,
        priority: (PRIORITY[(i.fields.priority?.name ?? '').toLowerCase()] ?? null) as 1 | 2 | 3 | null,
        completed: category(i) === 'done',
        checklist: [],
      };
    }),
  };
  return runOperation<JiraImportResultDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'task.import.jira', request: { projectId: ctx.projectId, projectKey, includeDone: input.includeDone, listId: input.listId, memberMap: input.memberMap } }, 201, async (tx) => {
    const r = await importPlanTx(tx, { ...ctx, role: ctx.role }, input.opId, { listId: input.listId, useSourceColumns: true, memberMap: input.memberMap, plan } as never);
    const byKey = new Map(issues.map((i) => [i.key, i]));
    const rows = [...r.idByKey.entries()].map(([key, taskId]) => {
      const i = byKey.get(key)!;
      return { taskId, key, workspaceId: ctx.workspaceId, projectId: ctx.projectId, summary: i.fields.summary?.slice(0, 500) ?? null, status: i.fields.status?.name ?? null, category: category(i), fetchedAt: new Date(), createdBy: ctx.actor.id };
    });
    for (let k = 0; k < rows.length; k += 500) await tx.insert(taskJiraLink).values(rows.slice(k, k + 500)).onConflictDoNothing();
    return { tasks: r.items.length, linked: rows.length, statuses: r.statuses, labels: r.labels, taskIds: r.items.map((t) => t.id) };
  });
}
