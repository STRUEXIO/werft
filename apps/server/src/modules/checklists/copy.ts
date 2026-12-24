import { and, eq, inArray } from 'drizzle-orm';
import { schema } from '../../platform/db/index.js';
import { chunked, type CopyRun } from '../templates/types.js';

const { checklistItem } = schema;

/** Checklisten kopierter Aufgaben – alle Punkte wieder offen */
export async function copyChecklists(run: CopyRun) {
  const ids = [...run.maps.task.keys()];
  const rows: (typeof checklistItem.$inferSelect)[] = [];
  await chunked(ids, 1000, async (part) => {
    rows.push(...(await run.tx.select().from(checklistItem).where(and(eq(checklistItem.projectId, run.from), inArray(checklistItem.taskId, part)))));
  });
  const values = rows.map((r) => ({ workspaceId: run.workspaceId, projectId: run.to, taskId: run.maps.task.get(r.taskId)!, text: r.text, done: false, position: r.position }));
  await chunked(values, 1000, (part) => run.tx.insert(checklistItem).values(part));
}
