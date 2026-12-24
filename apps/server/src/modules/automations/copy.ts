import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0066: Regeln kommen beim Duplizieren/als Vorlage nur PAUSIERT mit (nie automatisch aktiv), im Namen der
 * handelnden Person. Verweise auf Listen, Bereiche, Status, Etiketten und Ordner werden auf die Kopie abgebildet;
 * was es dort nicht gibt (Personen außerhalb des neuen Projekts), wird geleert; Formulare (ADR 0100) folgen ihrer Kopie.
 */
export async function copyRules(run: CopyRun) {
  const rows = await run.tx.select().from(schema.automationRule).where(eq(schema.automationRule.projectId, run.from));
  if (!rows.length) return;
  const maps: Record<string, Map<string, string>> = { listId: run.maps.list, areaId: run.maps.area, statusId: run.maps.status, labelId: run.maps.label, folderId: run.maps.folder, formId: run.maps.form };
  // ADR 0127: auch verschachtelte Einstellungen (eigene Regeln: Auslöser, Bedingungen, Aktionen) abbilden
  const mapValue = (k: string, v: unknown): unknown => {
    if (k in maps && typeof v === 'string') return maps[k]!.get(v) ?? null;
    if ((k === 'assigneeId' || k === 'userId') && typeof v === 'string') return run.members.has(v) ? v : null;
    if (Array.isArray(v)) return v.map((x) => mapValue('', x));
    if (v && typeof v === 'object') {
      if ((v as { kind?: string }).kind === 'person') return run.members.has((v as { userId: string }).userId) ? v : { kind: 'none' };
      return mapParams(v as Record<string, unknown>);
    }
    return v;
  };
  const mapParams = (p: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, mapValue(k, v)]));
  await run.tx.insert(schema.automationRule).values(
    rows.map((r) => ({ id: randomUUID(), workspaceId: run.workspaceId, projectId: run.to, recipe: r.recipe, trigger: r.trigger, name: r.name, params: mapParams(r.params), state: 'paused' as const, ownerId: run.actorId })),
  );
}
