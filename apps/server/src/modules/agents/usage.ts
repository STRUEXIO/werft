import { and, count, eq, gte, isNull, sql } from 'drizzle-orm';
import type { AgentUsageRow } from '@werft/contracts';
import { db } from '../../platform/db/index.js';
import { notFound } from '../../app/errors.js';
import { agentWorkspace, agent as a, agentUsage as u } from './schema.js';

// Billing metadata is best effort. Never replay a provider call if storage fails.
export function meter(workspaceId: string, id: string) {
  return async (input: number, output: number) => {
    await db
      .update(u)
      .set({ input, output })
      .where(and(eq(u.workspaceId, workspaceId), eq(u.id, id), eq(u.channel, 'api'), isNull(u.input)))
      .catch(() => undefined);
  };
}

export async function usageRows(workspaceId: string, projectId: string, days: 1 | 30): Promise<AgentUsageRow[]> {
  if (!(await db.select({ id: agentWorkspace.workspaceId }).from(agentWorkspace).where(eq(agentWorkspace.workspaceId, workspaceId))).length)
    throw notFound();
  const start = sql`date_trunc('day',now(),'UTC') - ${days - 1} * interval '24 hours'`;
  return db
    .select({
      channel: u.channel,
      model: u.model,
      provider: u.provider,
      target: u.target,
      agentId: u.agentId,
      name: a.name,
      starts: count(),
      automatic: sql<number>`count(*) filter (where ${u.automatic})`.mapWith(Number),
      revisions: sql<number>`count(*) filter (where ${u.revision})`.mapWith(Number),
      measured: count(u.input),
      input: sql<number>`coalesce(sum(${u.input}),0)`.mapWith(Number),
      output: sql<number>`coalesce(sum(${u.output}),0)`.mapWith(Number),
    })
    .from(u)
    .leftJoin(a, and(eq(u.agentId, a.id), eq(u.workspaceId, a.workspaceId), eq(u.projectId, a.projectId)))
    .where(and(eq(u.workspaceId, workspaceId), eq(u.projectId, projectId), gte(u.created, start)))
    .groupBy(u.channel, u.model, u.provider, u.target, u.agentId, a.name)
    .orderBy(u.channel, u.provider, u.model, a.name, u.agentId);
}
