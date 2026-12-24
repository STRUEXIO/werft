import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0093: Ziele und Risiken kommen als Ausgangslage mit – Ziele offen ohne Messwerte, Risiken offen ohne Prüfungen,
 * Freigabe für Gäste zurückgesetzt (gilt je Ausgabe). Zielwerte bleiben, ohne Vorlage-Beträge zu berühren.
 * Maßnahmen bleiben über die Verknüpfungen erhalten (`copyLinks`, Maps `goal`/`risk`).
 */
export async function copyGoals(run: CopyRun) {
  if (!run.include.structure || run.access.guest) return;
  const owner = (u: string | null) => (u && run.members.has(u) ? u : null);
  const goals = (await run.tx.select().from(schema.projectGoal).where(eq(schema.projectGoal.projectId, run.from))).filter((g) => run.access.sees(g.areaId) && g.state !== 'dropped');
  if (goals.length) {
    await run.tx.insert(schema.projectGoal).values(
      goals.map((g) => {
        const id = randomUUID();
        run.maps.goal.set(g.id, id);
        return { id, workspaceId: run.workspaceId, projectId: run.to, areaId: mapArea(run, g.areaId), title: g.title, criterion: g.criterion, unit: g.unit, baseline: g.baseline, target: g.target, dueDate: g.dueDate && run.shiftDays ? addDays(g.dueDate, run.shiftDays) : g.dueDate, ownerId: owner(g.ownerId), note: g.note, createdBy: run.actorId };
      }),
    );
  }
  const risks = (await run.tx.select().from(schema.projectRisk).where(eq(schema.projectRisk.projectId, run.from))).filter((r) => run.access.sees(r.areaId));
  if (risks.length) {
    await run.tx.insert(schema.projectRisk).values(
      risks.map((r) => {
        const id = randomUUID();
        run.maps.risk.set(r.id, id);
        return { id, workspaceId: run.workspaceId, projectId: run.to, areaId: mapArea(run, r.areaId), title: r.title, cause: r.cause, event: r.event, impact: r.impact, probability: r.probability, severity: r.severity, ownerId: owner(r.ownerId), createdBy: run.actorId };
      }),
    );
  }
}
