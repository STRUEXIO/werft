import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import { seesIntake } from '../access/service.js';
import { mapArea } from '../areas/copy.js';
import type { CopyRun } from '../templates/types.js';

/** ADR 0093: Resources (rooms, materials) come with – never bookings or assignments */
export async function copyResources(run: CopyRun) {
  if (!run.include.structure || !seesIntake(run.access)) return;
  const rows = (await run.tx.select().from(schema.projectResource).where(and(eq(schema.projectResource.projectId, run.from), eq(schema.projectResource.archived, false)))).filter((r) => run.access.sees(r.areaId));
  if (!rows.length) return;
  await run.tx.insert(schema.projectResource).values(
    rows.map((r) => ({ id: randomUUID(), workspaceId: run.workspaceId, projectId: run.to, areaId: mapArea(run, r.areaId), name: r.name, kind: r.kind, units: r.units, bufferMinutes: r.bufferMinutes, note: r.note, createdBy: run.actorId })),
  );
}
