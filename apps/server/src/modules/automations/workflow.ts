import { eq } from 'drizzle-orm';
import { schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import type { ProjectCtx } from '../tasks/service.js';

/** Listenbezogene Regeln folgen kopierten Spalten; beim Rückweg ersetzen wir alle Verweise auf die entfernten IDs. */
export async function remapWorkflowRules(tx: Tx, ctx: ProjectCtx, opId: string, listId: string, own: boolean, mapping: Map<string, string>) {
  const rows = await tx.select().from(schema.automationRule).where(eq(schema.automationRule.projectId, ctx.projectId)).for('update');
  const remap = (value: unknown, key = ''): unknown => {
    if (key === 'statusId' && typeof value === 'string') return mapping.get(value) ?? value;
    if (Array.isArray(value)) return value.map(v => remap(v));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v, k)]));
    return value;
  };
  for (const row of rows) {
    if (own && row.params.listId !== listId && (row.params.if as { listId?: string } | undefined)?.listId !== listId) continue;
    const params = remap(row.params) as Record<string, unknown>;
    if (JSON.stringify(params) === JSON.stringify(row.params)) continue;
    await tx.update(schema.automationRule).set({ params, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.automationRule.id, row.id));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId, type: 'access.changed', entityId: row.id, payload: {} });
  }
}
