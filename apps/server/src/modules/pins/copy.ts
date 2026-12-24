import { eq } from 'drizzle-orm';
import { schema } from '../../platform/db/index.js';
import { chunked, type CopyRun } from '../templates/types.js';

const { projectPin } = schema;

/** Pinned pages and files come along when the content comes along (topics are not copied) */
export async function copyPins(run: CopyRun) {
  const rows = await run.tx.select().from(projectPin).where(eq(projectPin.projectId, run.from));
  const map = { page: run.maps.page, file: run.maps.file, topic: new Map<string, string>() } as const;
  const values = rows
    .filter((r) => map[r.kind].has(r.targetId))
    .map((r) => ({ workspaceId: run.workspaceId, projectId: run.to, kind: r.kind, targetId: map[r.kind].get(r.targetId)!, pinnedBy: run.actorId }));
  await chunked(values, 1000, (part) => run.tx.insert(projectPin).values(part).onConflictDoNothing());
}
