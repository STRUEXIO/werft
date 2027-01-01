import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { config } from '../../app/config.js';
import { db, schema } from '../../platform/db/index.js';
import { taskCondition, type Access } from '../access/service.js';

const { task, automationRule, automationRun } = schema;
type Rule = typeof automationRule.$inferSelect;

// Interpret wall time once in the instance zone, then add elapsed minutes.
// PostgreSQL resolves repeated and missing hours using its standard-time offset.
export function scheduledMs(minutes: number, zone = config.timeZone) {
  return sql<number>`(extract(epoch from ((${task.dueDate} + ${task.dueTime}::time) at time zone ${zone}))::bigint
    + ${minutes}::int * 60) * 1000`.mapWith(Number);
}

export async function nextTimedTask(projectId: string, access: Access, minutes: number, filters: { listId: string | null; areaId: string | null; labelId: string | null }, id?: string) {
  const at = scheduledMs(minutes);
  const [row] = await db.select({ id: task.id, at }).from(task).where(and(
    eq(task.projectId, projectId), taskCondition(access), isNull(task.archivedAt), isNull(task.completedAt),
    isNotNull(task.dueTime), isNotNull(task.dueDate), id ? eq(task.id, id) : undefined,
    filters.listId ? eq(task.listId, filters.listId) : undefined,
    filters.areaId ? eq(task.areaId, filters.areaId) : undefined,
    filters.labelId ? sql`exists (select 1 from ${schema.taskLabel} where ${schema.taskLabel.taskId} = ${task.id} and ${schema.taskLabel.labelId} = ${filters.labelId})` : undefined,
    sql`${at} >= ${Date.now()}::bigint`,
  )).orderBy(at, task.id).limit(1);
  return row;
}

export async function dueBatch(rule: Rule, minutes: number, now: Date, access: Access) {
  const at = scheduledMs(minutes);
  const prefix = `${rule.id}:${rule.version}:clock:`;
  return db.select({ id: task.id, at }).from(task).where(and(
    eq(task.projectId, rule.projectId), taskCondition(access), isNull(task.archivedAt), isNotNull(task.dueTime), isNotNull(task.dueDate),
    sql`${at} between ${rule.updatedAt.getTime()}::bigint and ${now.getTime()}::bigint`,
    sql`${task.createdAt} <= to_timestamp(${at} / 1000.0)`,
    sql`(${task.completedAt} is null or ${task.completedAt} >= ${rule.updatedAt.toISOString()}::timestamptz)`,
    sql`not exists (select 1 from ${automationRun} where ${automationRun.runKey} =
      ${prefix} || ${task.id}::text || ':' || (${at})::text
      and (${automationRun.state} <> 'running' or ${automationRun.updatedAt} >= now() - interval '10 minutes'))`,
  )).orderBy(at, task.id).limit(500);
}

export async function stillActive(rule: Rule) {
  const [active] = await db.select({ id: automationRule.id }).from(automationRule).where(and(
    eq(automationRule.id, rule.id), eq(automationRule.version, rule.version), eq(automationRule.state, 'active'),
  ));
  return !!active;
}
