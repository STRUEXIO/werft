import { and, eq } from 'drizzle-orm';
import { todayIn } from '@werft/domain';
import type { TriggerKind } from '@werft/contracts';
import { config } from '../../app/config.js';
import { automationScope } from '../../platform/automationScope.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { enqueueJob, kickJobWorker } from '../../platform/jobs.js';

/**
 * Reason for automation ADR 0066 – from specialized services in their Transaction reported (no import of the
 * engine, so that no circle dependencies arise).Only if there are suitable active rules, a permanent order
 * arises.
 */
const { automationRule } = schema;

export interface Signal {
  workspaceId: string;
  projectId: string;
  trigger: TriggerKind;
  target: { kind: 'task' | 'intake' | 'file' | 'approval' | 'project' | 'commitment'; id: string };
  /** stable start (e.g., version, opId) – together with rule and version of the run key */
  key: string;
  actorId: string | null;
  /** ADR 0127: Details of the occasion (e.g. the person who became responsible) */
  detail?: string;
  /** Day of the event (deadlines are counted from this day – even with later repetition) */
  day: string;
}

/** Report the reason (in the professional transaction): only if there are suitable active rules */
export async function signal(tx: Tx, s: Omit<Signal, 'day'> & { day?: string }) {
  // ADR 0122: Archived projects do not trigger rules
  const [p] = await tx.select({ archivedAt: schema.project.archivedAt }).from(schema.project).where(eq(schema.project.id, s.projectId));
  if (!p || p.archivedAt) return;
  const [r] = await tx
    .select({ id: automationRule.id })
    .from(automationRule)
    .where(and(eq(automationRule.projectId, s.projectId), eq(automationRule.trigger, s.trigger), eq(automationRule.state, 'active')))
    .limit(1);
  if (!r) return;
  const scope = automationScope.getStore();
  await enqueueJob(tx, 'automation.signal', { ...s, day: s.day ?? todayIn(config.timeZone), depth: scope?.depth ?? 0, chain: scope?.chain ?? [] });
  queueMicrotask(kickJobWorker);
}

