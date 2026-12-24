import { and, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import { chunked, type CopyRun } from '../templates/types.js';

const { label, taskLabel } = schema;

/** Labels des Projekts (Struktur – immer) */
export async function copyLabels(run: CopyRun) {
  const rows = await run.tx.select().from(label).where(eq(label.projectId, run.from));
  for (const r of rows) run.maps.label.set(r.id, randomUUID());
  if (rows.length) await run.tx.insert(label).values(rows.map((r) => ({ id: run.maps.label.get(r.id)!, workspaceId: run.workspaceId, projectId: run.to, name: r.name, color: r.color })));
}

/** Labels an kopierten Aufgaben */
export async function copyTaskLabels(run: CopyRun) {
  const ids = [...run.maps.task.keys()];
  if (!ids.length) return;
  const rows: { taskId: string; labelId: string }[] = [];
  await chunked(ids, 1000, async (part) => {
    rows.push(...(await run.tx.select({ taskId: taskLabel.taskId, labelId: taskLabel.labelId }).from(taskLabel).where(and(eq(taskLabel.projectId, run.from), inArray(taskLabel.taskId, part)))));
  });
  const values = rows.filter((r) => run.maps.label.has(r.labelId)).map((r) => ({ projectId: run.to, taskId: run.maps.task.get(r.taskId)!, labelId: run.maps.label.get(r.labelId)! }));
  await chunked(values, 1000, (part) => run.tx.insert(taskLabel).values(part));
}
