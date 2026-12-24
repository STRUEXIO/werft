/*
 * F10 (ADR 0291): one Teams channel for all projects of a workspace – set by the workspace administration. Every live
 * project gets a managed Teams delivery (see `syncWorkspaceTeams`); project leads can pause it for their project.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { WebhookGroup, WorkspaceTeamsDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { requirePolicy } from '../policies/rules.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { chatFormatOf, checkUrl, syncWorkspaceTeams } from './webhooks.js';

const { workspace, projectWebhook } = schema;

export async function getTeams(actor: SessionUser, workspaceId: string): Promise<WorkspaceTeamsDto> {
  const { workspace: ws } = await requireWorkspace(actor, workspaceId, 'admin');
  const t = ws.settings?.teams ?? null;
  const [c] = await db
    .select({ n: sql<number>`count(*)::int`, paused: sql<number>`count(*) filter (where not ${projectWebhook.active})::int` })
    .from(projectWebhook)
    .where(and(eq(projectWebhook.workspaceId, workspaceId), eq(projectWebhook.managed, true)));
  return { kind: t ? chatFormatOf(t.url) : null, host: t ? new URL(t.url).host : null, groups: (t?.groups ?? ['tasks']) as WebhookGroup[], projects: t ? (c?.n ?? 0) : 0, paused: t ? (c?.paused ?? 0) : 0 };
}

export async function setTeams(actor: SessionUser, workspaceId: string, input: { opId: string; url?: string | null; groups: string[]; off?: boolean }) {
  const { workspace: ws } = await requireWorkspace(actor, workspaceId, 'admin');
  const saved = ws.settings?.teams ?? null;
  let value: { url: string; groups: string[] } | null = null;
  if (!input.off) {
    await requirePolicy(workspaceId, 'webhooks');
    const url = input.url ?? saved?.url;
    if (!url) throw badRequest('Bitte die Adresse eines Teams-Workflows angeben.');
    if (input.url) checkUrl(input.url, chatFormatOf(input.url));
    value = { url, groups: [...new Set(input.groups)] };
  }
  await runOperation({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: value ? 'workspace.teams' : 'workspace.teams.off', request: value ? { host: new URL(value.url).host, groups: value.groups, changedUrl: !!input.url } : { off: true } }, 200, async (tx) => {
    const [w] = await tx
      .update(workspace)
      .set({ settings: sql`${workspace.settings} || ${JSON.stringify({ teams: value })}::jsonb`, version: sql`${workspace.version} + 1` })
      .where(eq(workspace.id, workspaceId))
      .returning({ name: workspace.name, version: workspace.version });
    if (!value) await tx.delete(projectWebhook).where(and(eq(projectWebhook.workspaceId, workspaceId), eq(projectWebhook.managed, true)));
    await emitEvent(tx, { scope: { type: 'workspace', id: workspaceId }, workspaceId, type: 'workspace.updated', actorId: actor.id, opId: input.opId, entityId: workspaceId, payload: { name: w!.name, version: w!.version } });
    return {};
  }, () => ({}));
  if (value) await syncWorkspaceTeams(workspaceId);
  return getTeams(actor, workspaceId);
}
