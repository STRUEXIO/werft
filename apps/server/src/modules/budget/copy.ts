import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { addDays } from '@werft/domain';
import { schema } from '../../platform/db/index.js';
import { seesIntake } from '../access/service.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/**
 * ADR 0093: Budget items come with copy/new edition – plan amounts only from real projects (templates never,
 * ADR 0087), never commitments, expenses or receipts.
 */
export async function copyBudget(run: CopyRun) {
  if (!run.include.structure || !seesIntake(run.access)) return;
  const rows = (await run.tx.select().from(schema.budgetLine).where(eq(schema.budgetLine.projectId, run.from))).filter((l) => run.access.sees(l.areaId));
  if (!rows.length) return;
  const move = (d: string | null) => (d && run.shiftDays ? addDays(d, run.shiftDays) : d);
  await run.tx.insert(schema.budgetLine).values(
    rows.map((l) => {
      const id = randomUUID();
      run.maps.budget.set(l.id, id);
      return {
      id,
      workspaceId: run.workspaceId,
      projectId: run.to,
      areaId: mapArea(run, l.areaId),
      title: l.title,
      category: l.category,
      planCents: run.fromTemplate ? 0 : l.planCents,
      currency: l.currency,
      responsibleId: l.responsibleId && run.members.has(l.responsibleId) ? l.responsibleId : null,
      periodStart: move(l.periodStart),
      periodEnd: move(l.periodEnd),
      note: l.note,
      createdBy: run.actorId,
    };
    }),
  );
}

/**
 * ADR 0139: Shares come along when position and task come along – from templates without amounts such as the
 * plan, ADR 0087: Runs according to tasks (card) `task` filled.
 */
export async function copyAllocations(run: CopyRun) {
  if (!run.include.structure || run.fromTemplate) return;
  const rows = await run.tx.select().from(schema.budgetAllocation).where(eq(schema.budgetAllocation.projectId, run.from));
  const values = rows
    .filter((a) => run.maps.budget.has(a.lineId) && run.maps.task.has(a.taskId))
    .map((a) => ({ projectId: run.to, lineId: run.maps.budget.get(a.lineId)!, taskId: run.maps.task.get(a.taskId)!, cents: a.cents, note: a.note, updatedBy: run.actorId }));
  if (values.length) await run.tx.insert(schema.budgetAllocation).values(values);
}
