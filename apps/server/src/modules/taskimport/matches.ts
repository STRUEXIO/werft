import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ImportTasksInput } from '@werft/contracts';
import { unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { seesTask } from '../access/service.js';
import { updateTaskTx, type ProjectCtx } from '../tasks/service.js';

type Context = ProjectCtx & { role: string };

export async function findMatches(ctx: Context, source: string, ids: string[], tx?: Tx) {
  if (ctx.role === 'guest' || !ids.length) return [];
  const { task, taskImportRecord: record } = schema;
  const query = (tx ?? db).select({
    externalId: record.externalId, id: task.id, areaId: task.areaId,
    version: task.version, title: task.title, dueDate: task.dueDate,
  }).from(record).innerJoin(task, eq(record.taskId, task.id))
    .where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt),
      eq(record.source, source), inArray(record.externalId, ids))).orderBy(task.id);
  const rows = await (tx ? query.for('update', { of: task }) : query);
  return rows.filter(r => !ctx.access || seesTask(ctx.access, r))
    .map(({ areaId: _area, ...row }) => row);
}

export async function resolveMatches(tx: Tx, ctx: Context, input: ImportTasksInput) {
  const { source, plan, opId } = input;
  const tasks = plan.tasks;
  const existing = new Map<string, string>();
  if (ctx.role === 'guest' || (source !== 'jira' && source !== 'asana')) return { tasks, existing };
  const ids = tasks.flatMap(t => t.externalId ? [t.externalId] : []);
  if (!ids.length) return { tasks, existing };
  if (new Set(ids).size !== ids.length) throw unprocessable('Mehrere Zeilen haben dieselbe externe ID.');
  // Serialize file imports for this project before checking the reviewed versions.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ctx.projectId}, 76))`);
  const rows = await findMatches(ctx, source, ids, tx);
  const matches = new Map(rows.map(r => [r.externalId, r]));
  if (matches.size !== rows.length) throw unprocessable('Eine externe ID ist im Projekt mehrfach vorhanden.');
  for (const t of tasks) {
    const current = t.externalId ? matches.get(t.externalId) : undefined;
    if (!current && !t.match) continue;
    if (!current || current.id !== t.match?.id || current.version !== t.match.version)
      throw unprocessable('Importtreffer haben sich geändert. Bitte die Datei erneut prüfen.');
    if (t.match.action === 'copy') continue;
    existing.set(t.key, current.id);
    if (t.match.action === 'update') {
      if (ctx.role !== 'lead') throw unprocessable('Nur die Projektleitung kann vorhandene Aufgaben beim Import ändern.');
      const patch = {
        ...(current.title !== t.title ? { title: t.title } : {}),
        ...(t.dueDate && current.dueDate !== t.dueDate ? { dueDate: t.dueDate } : {}),
      };
      if (Object.keys(patch).length) await updateTaskTx(tx, ctx, current.id, { expectedVersion: current.version, patch }, opId);
    }
  }
  return { tasks: tasks.filter(t => !existing.has(t.key)), existing };
}
