import { and, eq } from 'drizzle-orm';
import { todayIn } from '@werft/domain';
import type { TriggerKind } from '@werft/contracts';
import { config } from '../../app/config.js';
import { automationScope } from '../../platform/automationScope.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { enqueueJob, kickJobWorker } from '../../platform/jobs.js';

/**
 * Anlass für Automationen (ADR 0066) – von Fachdiensten in IHRER Transaktion gemeldet (kein Import der Engine, damit
 * keine Kreisabhängigkeiten entstehen). Nur wenn es passende aktive Regeln gibt, entsteht ein dauerhafter Auftrag.
 */
const { automationRule } = schema;

export interface Signal {
  workspaceId: string;
  projectId: string;
  trigger: TriggerKind;
  target: { kind: 'task' | 'intake' | 'file' | 'approval' | 'project' | 'commitment'; id: string };
  /** stabiler Anlass (z. B. Fassung, opId) – zusammen mit Regel und Fassung der Laufschlüssel */
  key: string;
  actorId: string | null;
  /** ADR 0127: Einzelheit des Anlasses (z. B. die Person, die zuständig wurde) */
  detail?: string;
  /** Tag des Anlasses (Fristen werden ab diesem Tag gerechnet – auch bei späterer Wiederholung gleich) */
  day: string;
}

/** Anlass melden (in der fachlichen Transaktion): nur wenn es passende aktive Regeln gibt */
export async function signal(tx: Tx, s: Omit<Signal, 'day'> & { day?: string }) {
  // ADR 0122: archivierte Projekte lösen keine Regeln aus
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

