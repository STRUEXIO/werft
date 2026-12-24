import { and, desc, eq, ilike, inArray, isNull } from 'drizzle-orm';
import type { PlanChoice, PlanStep } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { ctxSees, toolAccess } from '../access/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { planModuleRelease } from './schema.js';

type Q = Tx | typeof db;
export const release = async (q: Q, workspaceId: string, id: string) => (await q.select().from(planModuleRelease).where(and(eq(planModuleRelease.workspaceId, workspaceId), eq(planModuleRelease.id, id))))[0];
export const releases = (q: Q, workspaceId: string) => q.select().from(planModuleRelease).where(eq(planModuleRelease.workspaceId, workspaceId)).orderBy(desc(planModuleRelease.number), desc(planModuleRelease.createdAt));

/** A linked object may have moved into a private area after the step was saved. */
export async function visibleSteps(q: Q, ctx: ProjectCtx, steps: PlanStep[]): Promise<PlanStep[]> {
  const visible = new Set<string>();
  for (const [kind, table, tool] of [['task', schema.task, 'tasks'], ['page', schema.docPage, 'docs'], ['folder', schema.folder, 'files'], ['event', schema.projectEvent, 'events']] as const) {
    const ids = steps.flatMap(s => s.refs.filter(r => r.kind === kind).map(r => r.id));
    if (!ids.length) continue;
    const access = tool === 'tasks' ? ctx.access : toolAccess(ctx.access, tool);
    for (const row of await q.select({ id: table.id, areaId: table.areaId }).from(table).where(and(eq(table.projectId, ctx.projectId), inArray(table.id, ids)))) {
      if (ctxSees({ ...ctx, access }, row.areaId)) visible.add(`${kind}/${row.id}`);
    }
  }
  return steps.map(s => ({ ...s, refs: s.refs.filter(r => visible.has(`${r.kind}/${r.id}`)) }));
}

/** Search is bounded and filters private/disabled scopes before returning titles. */
export async function choices(ctx: ProjectCtx, search: string): Promise<PlanChoice[]> {
  const out: PlanChoice[] = [];
  const kinds = [
    { kind: 'task' as const, table: schema.task, title: schema.task.title, tool: 'tasks' as const },
    { kind: 'page' as const, table: schema.docPage, title: schema.docPage.title, tool: 'docs' as const },
    { kind: 'folder' as const, table: schema.folder, title: schema.folder.name, tool: 'files' as const },
    { kind: 'event' as const, table: schema.projectEvent, title: schema.projectEvent.title, tool: 'events' as const },
  ];
  for (const k of kinds) {
    const access = k.tool === 'tasks' ? ctx.access : toolAccess(ctx.access, k.tool);
    // Restrict by project in SQL; visibility is evaluated on each candidate before it leaves this module.
    const rows = await db.select().from(k.table).where(and(eq(k.table.projectId, ctx.projectId), k.kind === 'task' ? isNull(schema.task.parentId) : undefined, search ? ilike(k.title, `%${search.replace(/[%_]/g, '\\$&')}%`) : undefined)).limit(200);
    for (const row of rows) {
      const r = row as unknown as { id: string; title?: string; name?: string; version: number; areaId: string | null; archivedAt?: Date | null; deletedAt?: Date | null; roleKey?: string | null; anchorRule?: PlanChoice['anchorRule'] };
      if (r.archivedAt || r.deletedAt || !ctxSees({ ...ctx, access }, r.areaId)) continue;
      out.push({ kind: k.kind, id: r.id, title: r.title ?? r.name ?? '', version: r.version, ...(k.kind === 'task' ? { roleKey: r.roleKey, anchorRule: r.anchorRule } : {}) });
      if (out.filter(x => x.kind === k.kind).length >= 50) break;
    }
  }
  return out;
}
