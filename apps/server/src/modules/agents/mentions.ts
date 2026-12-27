import { createHash } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { agentRun as r } from './schema.js';

type Scope = { workspaceId: string; projectId: string; taskId: string; agentId: string; requestedBy: string };
export async function readMention(q: Tx | typeof db, scope: Scope, name: string, sourceId?: string) {
  const c = s.comment;
  if (/^(ai|ki)$/i.test(name)) return null;
  const [row] = await q
    .select({ id: c.id, version: c.version, body: c.body })
    .from(c)
    .where(
      and(
        eq(c.workspaceId, scope.workspaceId),
        eq(c.projectId, scope.projectId),
        eq(c.taskId, scope.taskId),
        eq(c.authorId, scope.requestedBy),
        isNull(c.bot),
        isNull(c.deletedAt),
        sourceId ? eq(c.id, sourceId) : undefined
      )
    )
    .orderBy(desc(c.createdAt), desc(c.id))
    .limit(1);
  if (!row) return null;
  const body = row.body.trimStart();
  const prefix = '@' + name;
  const rest = body.slice(prefix.length);
  if (body.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase() || !/^[\s,:]/.test(rest)) return null;
  const instruction = rest.replace(/^[\s,:]+/, '');
  if (!instruction || instruction.length > 2000) return null;
  if (
    !sourceId &&
    (
      await q
        .select({ id: r.id })
        .from(r)
        .where(and(eq(r.sourceId, row.id), eq(r.sourceVersion, row.version)))
        .limit(1)
    ).length
  )
    return null;
  return { id: row.id, version: row.version, instruction };
}

export async function scopedDraft(q: Tx | typeof db, scope: Scope, state: 'accepted' | 'rejected', id?: string) {
  const c = s.comment;
  if (state === 'rejected') {
    if (!id) return null;
    const [parent] = await q.select({ body: r.privateBody, digest: r.digest }).from(r).where(and(
      eq(r.workspaceId, scope.workspaceId), eq(r.projectId, scope.projectId), eq(r.taskId, scope.taskId),
      eq(r.agentId, scope.agentId), eq(r.requestedBy, scope.requestedBy), eq(r.state, state), eq(r.commentId, id)
    ));
    return parent?.body && createHash('sha256').update(parent.body).digest('hex') === parent.digest
      ? { id, body: parent.body } : null;
  }
  const [draft] = await q
    .select({ id: c.id, body: c.body })
    .from(r)
    .innerJoin(c, eq(c.id, r.commentId))
    .where(
      and(
        eq(r.workspaceId, scope.workspaceId),
        eq(r.projectId, scope.projectId),
        eq(r.taskId, scope.taskId),
        eq(r.agentId, scope.agentId),
        eq(r.requestedBy, scope.requestedBy),
        eq(r.state, state),
        eq(c.version, 1),
        eq(c.taskId, scope.taskId),
        eq(c.projectId, scope.projectId),
        eq(c.workspaceId, scope.workspaceId),
        eq(c.bot, 'assistant'),
        isNull(c.deletedAt),
        id ? eq(c.id, id) : undefined
      )
    )
    .orderBy(desc(r.created))
    .limit(1);
  return draft;
}
