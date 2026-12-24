import { and, eq, isNull, sql } from 'drizzle-orm';
import { addDays } from '@werft/domain';
import type { ProjectStatisticsDto } from '@werft/contracts';
import { db, schema } from '../../platform/db/index.js';
import { config } from '../../app/config.js';
import { areaCondition, taskCondition } from '../access/service.js';
import { areaScope, scopeCondition } from '../areas/service.js';
import type { JournalCtx } from './policy.js';

/** Aggregationen statt begrenzter Aufgaben-Seiten. Alle Zahlen folgen derselben Sicht und Bereichsauswahl. */
export async function statistics(ctx: JournalCtx, today: string, area?: string): Promise<ProjectStatisticsDto> {
  const { task: t, taskStatus: s, taskAssignee: a, user: u, area: ar } = schema;
  const scope = await areaScope(db, ctx.projectId, area);
  const live = and(eq(t.workspaceId, ctx.workspaceId), eq(t.projectId, ctx.projectId), isNull(t.archivedAt), isNull(t.parentId), taskCondition(ctx.access), scopeCondition(scope, t.areaId));
  const count = sql<number>`count(*)::int`;
  const from = addDays(today, -27), zone = config.timeZone || 'Europe/Berlin';
  const weekEnd = addDays(today, 6);
  const [totals, status, areas, assignees, created, completed, week] = await Promise.all([
    db.select({ total: count, open: sql<number>`count(*) filter(where ${t.completedAt} is null)::int`, done: sql<number>`count(*) filter(where ${t.completedAt} is not null)::int`, overdue: sql<number>`count(*) filter(where ${t.completedAt} is null and ${t.dueDate} < ${today})::int`, dueWeek: sql<number>`count(*) filter(where ${t.completedAt} is null and ${t.dueDate} between ${today} and ${weekEnd})::int` }).from(t).where(live),
    db.select({ id: s.id, title: s.name, color: s.color, count }).from(t).innerJoin(s, eq(s.id, t.statusId)).where(and(live, isNull(t.completedAt))).groupBy(s.id, s.name, s.color).orderBy(s.name),
    db.select({ id: ar.id, title: sql<string>`coalesce(${ar.name}, 'Allgemein')`, color: ar.color, count }).from(t).leftJoin(ar, eq(ar.id, t.areaId)).where(and(live, isNull(t.completedAt))).groupBy(ar.id, ar.name, ar.color).orderBy(ar.name),
    db.select({ id: u.id, title: sql<string>`coalesce(${u.name}, 'Nicht zugewiesen')`, count }).from(t).leftJoin(a, eq(a.taskId, t.id)).leftJoin(u, eq(u.id, a.userId)).where(and(live, isNull(t.completedAt))).groupBy(u.id, u.name).orderBy(u.name),
    db.select({ day: sql<string>`to_char(${t.createdAt} at time zone ${zone}, 'YYYY-MM-DD')`, count }).from(t).where(and(live, sql`(${t.createdAt} at time zone ${zone})::date between ${from}::date and ${today}::date`)).groupBy(sql`1`),
    db.select({ day: sql<string>`to_char(${t.completedAt} at time zone ${zone}, 'YYYY-MM-DD')`, count }).from(t).where(and(live, sql`(${t.completedAt} at time zone ${zone})::date between ${from}::date and ${today}::date`)).groupBy(sql`1`),
    db.select({ id: u.id, title: u.name, due: sql<number>`count(*) filter(where ${t.dueDate} between ${today} and ${weekEnd})::int`, overdue: sql<number>`count(*) filter(where ${t.dueDate} < ${today})::int` }).from(t).innerJoin(a, eq(a.taskId, t.id)).innerJoin(u, eq(u.id, a.userId)).where(and(live, isNull(t.completedAt), sql`${t.dueDate} <= ${weekEnd}`)).groupBy(u.id, u.name).orderBy(u.name),
  ]);
  const allAreas = await db.select({ id: ar.id, name: ar.name, color: ar.color, parentId: ar.parentId }).from(ar).where(and(eq(ar.workspaceId, ctx.workspaceId), eq(ar.projectId, ctx.projectId), areaCondition(ctx.access, ar.id), scopeCondition(scope, ar.id)));
  const areaCounts = new Map(areas.map(x => [x.id, { ...x }]));
  for (const x of areas) { let parent = allAreas.find(a => a.id === x.id)?.parentId; const seen = new Set<string>(); while (parent && !seen.has(parent)) { seen.add(parent); const a = allAreas.find(a => a.id === parent); if (!a) break; const item = areaCounts.get(a.id) ?? { id: a.id, title: a.name, color: a.color, count: 0 }; areaCounts.set(a.id, { ...item, count: item.count + x.count }); parent = a.parentId; } }
  return { ...totals[0]!, status, areas: [...areaCounts.values()], assignees, week: week.map(x => ({ id: x.id, title: x.title ?? '', due: x.due, overdue: x.overdue })), trend: Array.from({ length: 28 }, (_, i) => { const day = addDays(from, i); return { day, created: created.find(x => x.day === day)?.count ?? 0, completed: completed.find(x => x.day === day)?.count ?? 0 }; }) };
}
