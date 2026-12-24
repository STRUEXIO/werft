import { scopeCondition, type AreaScope } from '../areas/service.js';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { EventType, PinKind, PinnedItemDto } from '@werft/contracts';
import { notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaCondition, areaOf, ctxSees, seesTool, toolAccess, toolOfKind, type Access } from '../access/service.js';
import type { ProjectCtx } from '../tasks/service.js';

type Q = Tx | typeof db;
const { projectPin, docPage, file, folder, talkTopic } = schema;

/** Event type per content – thus falls under the range rules of the tools (only those who see the content will find out about it) */
const EVENT: Record<PinKind, EventType> = { page: 'page.pinned', file: 'file.pinned', topic: 'talk.pinned' };

/**
 * As with tasks: members are allowed to pin, guests are not (guest list). Hiding the tool does not remove
 * anything – only the display follows the connected tool.
 */
export async function setPin(ctx: ProjectCtx, input: { opId: string; kind: PinKind; targetId: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ kind: PinKind; targetId: string; on: boolean }>(
    { scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'pin.set', request: { projectId: ctx.projectId, ...request } },
    200,
    async (tx) => {
      const at = await areaOf(tx, input.kind, input.targetId);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, at.areaId) || !seesTool(ctx.access, toolOfKind(input.kind) ?? '')) throw notFound();
      if (input.on) {
        await tx
          .insert(projectPin)
          .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, kind: input.kind, targetId: input.targetId, pinnedBy: ctx.actor.id })
          .onConflictDoNothing();
      } else {
        await tx.delete(projectPin).where(and(eq(projectPin.projectId, ctx.projectId), eq(projectPin.kind, input.kind), eq(projectPin.targetId, input.targetId)));
      }
      const body = { kind: input.kind, targetId: input.targetId, on: input.on };
      await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: EVENT[input.kind], actorId: ctx.actor.id, opId, entityId: input.targetId, payload: body, area: at.areaId });
      return body;
    },
  );
}

/** Sticked to a project that still exists and that the person sees – last sticked first */
export async function pinnedItems(q: Q, projectId: string, access?: Access, scope?: AreaScope): Promise<PinnedItemDto[]> {
  const out: PinnedItemDto[] = [];
  // Only from tools connected (hidden = out of the way; the marking remains for later)
  const [p] = await q.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, projectId));
  const tools = (p?.settings?.tools ?? []).filter((x) => seesTool(access, x));
  const base = (kind: PinKind) => and(eq(projectPin.projectId, projectId), eq(projectPin.kind, kind));
  if (tools.includes('docs')) {
    const rows = await q
      .select({ id: docPage.id, title: docPage.title, pinnedAt: projectPin.pinnedAt })
      .from(projectPin)
      .innerJoin(docPage, eq(docPage.id, projectPin.targetId))
      .where(and(base('page'), eq(docPage.projectId, projectId), isNull(docPage.archivedAt), access ? areaCondition(toolAccess(access, 'docs'), docPage.areaId) : undefined, scopeCondition(scope, docPage.areaId)));
    out.push(...rows.map((r) => ({ kind: 'page' as const, id: r.id, title: r.title, folderId: null, pinnedAt: r.pinnedAt.toISOString() })));
  }
  if (tools.includes('files')) {
    const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
    const rows = await q
      .select({ id: file.id, title: file.name, folderId: file.folderId, pinnedAt: projectPin.pinnedAt })
      .from(projectPin)
      .innerJoin(file, eq(file.id, projectPin.targetId))
      .where(and(base('file'), eq(file.projectId, projectId), isNull(file.deletedAt), access ? areaCondition(toolAccess(access, 'files'), fileArea) : undefined, scopeCondition(scope, fileArea)));
    out.push(...rows.map((r) => ({ kind: 'file' as const, id: r.id, title: r.title, folderId: r.folderId, pinnedAt: r.pinnedAt.toISOString() })));
  }
  if (tools.includes('talk')) {
    const rows = await q
      .select({ id: talkTopic.id, title: talkTopic.title, pinnedAt: projectPin.pinnedAt })
      .from(projectPin)
      .innerJoin(talkTopic, eq(talkTopic.id, projectPin.targetId))
      .where(and(base('topic'), eq(talkTopic.projectId, projectId), isNull(talkTopic.deletedAt), access ? areaCondition(toolAccess(access, 'talk'), talkTopic.areaId) : undefined, scopeCondition(scope, talkTopic.areaId)));
    out.push(...rows.map((r) => ({ kind: 'topic' as const, id: r.id, title: r.title, folderId: null, pinnedAt: r.pinnedAt.toISOString() })));
  }
  return out.sort((a, b) => b.pinnedAt.localeCompare(a.pinnedAt)).slice(0, 20);
}

/** Only the IDs (for “Tackle”/“Solve” in the tools) */
export async function pinnedIds(q: Q, projectId: string): Promise<{ kind: PinKind; targetId: string }[]> {
  return q.select({ kind: projectPin.kind, targetId: projectPin.targetId }).from(projectPin).where(eq(projectPin.projectId, projectId)).orderBy(desc(projectPin.pinnedAt));
}
