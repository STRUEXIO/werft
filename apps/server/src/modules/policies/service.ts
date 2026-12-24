/*
 * F7, ADR 0282: admin console and policies. The console shows each workspace with metadata only (counts, admins,
 * storage, last activity, external accesses, policies) – never content, in line with the island principle.
 * Instance policies: full instance admins. Workspace policies: workspace admins or the delegated scope 'workspaces';
 * a workspace can only be stricter than the instance (switching on what the instance forbids has no effect).
 */
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { instancePoliciesInput, Policies, PoliciesDto, WorkspaceOverviewDto, workspacePoliciesInput } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { notFound, versionConflict } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { getInstance } from '../administration/repository.js';
import { requireAdminScope, requireInstanceAdmin, requireWorkspace } from '../workspaces/policy.js';
import { full, instancePolicies, setInstancePolicies } from './rules.js';

const clean = (p: Policies): Policies => Object.fromEntries(Object.entries(p).filter(([, v]) => v === false)) as Policies;

export async function instanceDto(actor: SessionUser): Promise<PoliciesDto> {
  requireAdminScope(actor, 'workspaces');
  const row = await getInstance();
  const instance = full(row?.policies);
  return { version: row?.version ?? 0, instance, effective: instance };
}

export async function saveInstance(actor: SessionUser, input: z.infer<typeof instancePoliciesInput>) {
  requireInstanceAdmin(actor);
  const r = await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.policies', request: input }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    const version = row?.version ?? 0;
    if (input.expectedVersion !== version) throw versionConflict(null);
    const policies = clean(input.policies);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, policies, version: version + 1 })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { policies, version: version + 1 } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return { ok: true as const };
  });
  setInstancePolicies((await getInstance())?.policies);
  return { ...r, body: await instanceDto(actor) };
}

/** workspace admins of the workspace – or delegated console rights (without being a member) */
async function workspaceAccess(actor: SessionUser, workspaceId: string) {
  if (actor.isInstanceAdmin || actor.adminScopes?.includes('workspaces')) {
    const [w] = await db.select().from(schema.workspace).where(eq(schema.workspace.id, workspaceId));
    if (!w) throw notFound();
    return w;
  }
  return (await requireWorkspace(actor, workspaceId, 'admin')).workspace;
}

export async function workspaceDto(actor: SessionUser, workspaceId: string): Promise<PoliciesDto> {
  const w = await workspaceAccess(actor, workspaceId);
  const own = w.settings?.policies ?? {};
  const inst = instancePolicies();
  const workspace = full(own);
  const instance = full(inst);
  return { version: w.version, instance, workspace, effective: full({ ...Object.fromEntries(Object.keys(workspace).map((k) => [k, instance[k as keyof typeof instance] && workspace[k as keyof typeof workspace]])) }) };
}

export async function saveWorkspace(actor: SessionUser, workspaceId: string, input: z.infer<typeof workspacePoliciesInput>) {
  await workspaceAccess(actor, workspaceId);
  const r = await runOperation({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'workspace.policies', request: input }, 200, async (tx) => {
    const [w] = await tx.select().from(schema.workspace).where(eq(schema.workspace.id, workspaceId)).for('update');
    if (!w) throw notFound();
    if (w.version !== input.expectedVersion) throw versionConflict(null);
    const settings = { ...(w.settings ?? {}), policies: clean(input.policies) };
    await tx.update(schema.workspace).set({ settings, version: w.version + 1 }).where(eq(schema.workspace.id, workspaceId));
    await emitEvent(tx, { scope: { type: 'workspace' as const, id: workspaceId }, workspaceId, type: 'workspace.updated', actorId: actor.id, opId: input.opId, entityId: workspaceId, payload: { name: w.name, version: w.version + 1 } });
    return { ok: true as const };
  });
  return { ...r, body: await workspaceDto(actor, workspaceId) };
}

/** Console: all workspaces with metadata – one query per kind, grouped */
export async function overview(actor: SessionUser): Promise<WorkspaceOverviewDto[]> {
  requireAdminScope(actor, 'workspaces');
  const ws = await db.select().from(schema.workspace).orderBy(schema.workspace.name);
  const by = async (q: ReturnType<typeof sql>) => new Map(((await db.execute(q)) as unknown as { id: string; n: string | number }[]).map((r) => [r.id, Number(r.n)]));
  const [members, suspended, guests, projects, files, attachments, assets, shares, links, feeds, hooks] = await Promise.all([
    by(sql`select workspace_id as id, count(*) as n from workspace_member where role <> 'guest' and not suspended group by 1`),
    by(sql`select workspace_id as id, count(*) as n from workspace_member where suspended group by 1`),
    by(sql`select workspace_id as id, count(*) as n from workspace_member where role = 'guest' and not suspended group by 1`),
    by(sql`select workspace_id as id, count(*) as n from project where trashed_at is null group by 1`),
    by(sql`select f.workspace_id as id, coalesce(sum(v.size), 0) as n from file_version v join file f on f.id = v.file_id group by 1`),
    by(sql`select workspace_id as id, coalesce(sum(size), 0) as n from attachment group by 1`),
    by(sql`select workspace_id as id, coalesce(sum(size), 0) as n from doc_asset group by 1`),
    by(sql`select workspace_id as id, count(*) as n from share_link where revoked_at is null and (expires_on is null or expires_on >= current_date) group by 1`),
    by(sql`select workspace_id as id, count(*) as n from project_link where revoked_at is null and (expires_on is null or expires_on >= current_date) group by 1`),
    by(sql`select workspace_id as id, count(*) as n from calendar_feed group by 1`),
    by(sql`select workspace_id as id, count(*) as n from project_webhook where active and stopped_at is null group by 1`),
  ]);
  const last = new Map(((await db.execute(sql`select workspace_id as id, max(created_at) as at from event group by 1`)) as unknown as { id: string; at: Date | string }[]).map((r) => [r.id, new Date(r.at).toISOString()]));
  const admins = await db
    .select({ ws: schema.workspaceMember.workspaceId, id: schema.user.id, name: schema.user.name, email: schema.user.email })
    .from(schema.workspaceMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.workspaceMember.userId))
    .where(sql`${schema.workspaceMember.role} = 'admin' and not ${schema.workspaceMember.suspended}`)
    .orderBy(schema.user.name);
  return ws.map((w) => ({
    id: w.id,
    name: w.name,
    slug: w.slug,
    createdAt: w.createdAt.toISOString(),
    archivedAt: w.archivedAt?.toISOString() ?? null,
    members: members.get(w.id) ?? 0,
    suspended: suspended.get(w.id) ?? 0,
    guests: guests.get(w.id) ?? 0,
    admins: admins.filter((a) => a.ws === w.id).map(({ id, name, email }) => ({ id, name, email })),
    projects: projects.get(w.id) ?? 0,
    storageBytes: (files.get(w.id) ?? 0) + (attachments.get(w.id) ?? 0) + (assets.get(w.id) ?? 0),
    lastActivity: last.get(w.id) ?? null,
    external: { shareLinks: shares.get(w.id) ?? 0, projectLinks: links.get(w.id) ?? 0, calendarFeeds: feeds.get(w.id) ?? 0, webhooks: hooks.get(w.id) ?? 0 },
    policies: full(w.settings?.policies),
    policiesVersion: w.version,
  }));
}
