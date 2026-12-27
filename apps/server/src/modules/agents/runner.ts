import { groupWork } from './groupChat.js';
import { chatWork } from './chat.js';
import { notify } from '../notifications/service.js';
import { readMention, scopedDraft } from './mentions.js';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, lt, or, asc } from 'drizzle-orm';
import type { z } from 'zod';
import type { runnerInput } from './routes.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { audit } from '../../platform/audit.js';
import { emitEvent } from '../../platform/events.js';
import { storeBuffer, remove } from '../../platform/files.js';
import { AppError, forbidden, notFound } from '../../app/errors.js';
import { dtoOfComment, emitTaskCounts } from '../comments/service.js';
import { toDto } from '../attachments/service.js';
import { requireProject } from '../projects/policy.js';
import { seesTask } from '../access/service.js';
import { agent as a, agentRun as r } from './schema.js';
import { hash, enabled, conflict } from './service.js';

export async function redeem(input: { code: string; device: string; credential: string }) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(a)
      .set({ codeHash: null, device: input.device, credential: input.credential })
      .where(and(eq(a.codeHash, hash(input.code)), gt(a.expires, new Date()), isNull(a.revoked)))
      .returning();
    if (!row || !(await enabled(tx, row.workspaceId))) throw notFound();
    await audit(tx, { workspaceId: row.workspaceId, projectId: row.projectId, action: 'agent.redeem', target: row.id });
    return { pending: true };
  });
}
type Run = typeof r.$inferSelect;
async function context(tx: Tx, run: Run, leadOnly: boolean) {
  const [user] = await tx.select().from(s.user).where(eq(s.user.id, run.requestedBy));
  if (!user) return null;
  const p = await requireProject(user, run.projectId, 'member', tx).catch((e: unknown) => {
    if (e instanceof AppError) return null;
    throw e;
  });
  if (
    !p ||
    p.project.workspaceId !== run.workspaceId ||
    p.project.archivedAt ||
    p.project.trashedAt ||
    p.role === 'guest' ||
    (leadOnly && p.role !== 'lead') ||
    p.access.stage ||
    p.access.tools
  )
    return null;
  const [task] = await tx
    .select()
    .from(s.task)
    .where(and(eq(s.task.id, run.taskId), eq(s.task.projectId, run.projectId), isNull(s.task.archivedAt)))
    .for('share');
  return task && task.version === run.version && seesTask(p.access, task) ? task : null;
}
export async function dispatch(
  key: string | { workspaceId: string; agentId: string; runId: string },
  input: z.infer<typeof runnerInput>,
  failure?: import('@werft/contracts').AgentFailure
) {
  // HTTP callers can supply only a token. Internal jobs are bound to a single run.
  const internal = typeof key !== 'string';
  const auth = and(
    isNull(a.revoked),
    internal
      ? and(eq(a.id, key.agentId), eq(a.workspaceId, key.workspaceId), isNull(a.credential))
      : and(eq(a.credential, hash(key)), isNull(a.apiTarget))
  );
  const [identity] = await db.select().from(a).where(auth);
  if (!identity || (internal && !identity.apiTarget)) throw forbidden();
  if (!identity.confirmed && identity.expires.getTime() <= Date.now()) throw forbidden();
  if (!identity.confirmed) return { pending: true };
  const { workspaceId, projectId, id: agentId } = identity;
  const { action, opId } = input;
  if (input.chatId || input.chat) {
    if (internal || identity.device !== 'Werft Codex' || input.runId) throw forbidden();
    if (input.chatId) {
      if (action !== 'fail' && !(action === 'result' && input.text)) throw forbidden();
      const finish = { id: input.chatId, answer: action === 'result' ? input.text : undefined };
      return (await groupWork(key, agentId, finish)) ?? chatWork(key, agentId, finish);
    }
    if (action !== 'claim') throw forbidden();
  }
  if (action === 'heartbeat' || action === 'context') {
    if (internal || identity.device !== 'Werft MCP') throw forbidden();
    if (action === 'heartbeat') {
      if (!identity.heartbeat || identity.heartbeat.getTime() < Date.now() - 15000) await db.update(a).set({ heartbeat: new Date() }).where(auth);
      return { ok: true };
    }
  }
  const id = randomUUID();
  const storageKey = workspaceId + '/' + id;
  let stored = false;
  // Do not fill the operation journal with empty polls.
  if (!internal && action === 'claim') {
    const [available] = await db
      .select({ id: r.id })
      .from(r)
      .where(
        and(eq(r.workspaceId, workspaceId), eq(r.agentId, agentId), or(eq(r.state, 'queued'), and(eq(r.state, 'running'), lt(r.lease, new Date()))))
      )
      .limit(1);
    if (!available) {
      if (input.chat) return (await groupWork(key, agentId)) ?? chatWork(key, agentId);
      if (!identity.heartbeat || Date.now() - identity.heartbeat.getTime() > 15000) await db.update(a).set({ heartbeat: new Date() }).where(auth);
      return { idle: true };
    }
  }
  try {
    const result = await runOperation<Record<string, unknown>>(
      { scope: workspaceId, actorId: 'runner:' + agentId, opId, kind: 'agent.' + action, request: input },
      200,
      async (tx) => {
        if (!(await enabled(tx, workspaceId))) throw forbidden();
        const [agent] = await tx
          .update(a)
          .set({ heartbeat: new Date() })
          .where(and(auth, eq(a.workspaceId, workspaceId), eq(a.projectId, projectId)))
          .returning();
        if (!agent?.confirmed) throw forbidden();
        const claim = action === 'claim';
        if (!claim && !input.runId) conflict();
        const match = and(
          eq(r.workspaceId, workspaceId),
          eq(r.projectId, projectId),
          eq(r.agentId, agentId),
          internal ? eq(r.id, key.runId) : undefined,
          claim ? or(eq(r.state, 'queued'), and(eq(r.state, 'running'), lt(r.lease, new Date()))) : eq(r.id, input.runId!)
        );
        const [run] = await tx.select().from(r).where(match).orderBy(asc(r.created)).limit(1).for('update');
        if (!run && claim) return { idle: true };
        if (!run) throw notFound();
        if (!claim && (run.state !== 'running' || run.attempt !== input.attempt || !run.lease || run.lease.getTime() <= Date.now())) conflict();
        const task = await context(tx, run, agent.leadOnly);
        const where = and(eq(r.id, run.id), eq(r.workspaceId, workspaceId));
        if (task && action !== 'renew' && action !== 'context')
          await emitEvent(tx, {
            scope: { type: 'project', id: projectId },
            workspaceId,
            actorId: null,
            opId,
            type: 'task.agents',
            entityId: task.id,
            area: task.areaId,
            task: task.id,
          });
        const source = task && run.sourceId ? await readMention(tx, run, agent.name, run.sourceId) : null;
        const draft = task && run.draftId ? await scopedDraft(tx, run, run.feedback ? 'rejected' : 'accepted', run.draftId) : null;
        if (!task || (run.sourceId && source?.version !== run.sourceVersion) || (run.draftId && !draft)) {
          if (action === 'context') conflict();
          await tx.update(r).set({ state: 'cancelled' }).where(where);
          return { cancelled: true };
        }
        const lease = new Date(Date.now() + (internal ? 420000 : 60000));
        if (action !== 'renew')
          await audit(tx, {
            workspaceId,
            projectId,
            action: 'agent.' + action,
            target: run.id,
            detail: { agentId, attempt: run.attempt + (claim ? 1 : 0) },
          });
        const notifyRequester = (kind: 'agent_review' | 'agent_failed') => notify(tx, {
          workspaceId, projectId, taskId: task.id, actorId: null, userIds: [run.requestedBy],
          kind, title: task.title, excerpt: agent.name,
        });
        // A lost Codex response may already have consumed provider quota.
        if (action === 'fail' || (claim && run.state === 'running' && (internal || agent.device === 'Werft Codex' || agent.device === 'Werft MCP'))) {
          await tx
            .update(r)
            .set({ state: 'failed', failure: claim ? 'timeout' : (failure ?? 'runner'), lease: null })
            .where(where);
          await notifyRequester('agent_failed');
          await audit(tx, { workspaceId, projectId, action: 'agent.failed', target: run.id, detail: { agentId } });
          return { cancelled: true };
        }
        if (claim || action === 'context') {
          const attempt = claim ? run.attempt + 1 : run.attempt;
          if (claim) await tx.update(r).set({ state: 'running', attempt, lease }).where(where);
          return {
            ...(internal ? { target: agent.apiTarget, instructions: agent.instructions } : {}),
            runId: run.id,
            attempt,
            title: task.title,
            description: task.description,
            answer: run.answer,
            instruction: run.feedback ?? source?.instruction,
            previousDraft: draft?.body,
          };
        }
        if (action === 'renew') {
          await tx.update(r).set({ lease }).where(where);
          return { ok: true };
        }
        if (!input.text) conflict();
        if (action === 'question') {
          if (run.question) conflict();
          await tx.update(r).set({ state: 'waiting', question: input.text, lease: null }).where(where);
          return { ok: true };
        }
        const taskId = task.id;
        const body =
          agent.name +
          (internal ? ' · API\n' : agent.device === 'Werft Codex' ? ' · Codex\n' : agent.device === 'Werft MCP' ? ' · MCP\n' : ' · Mock\n') +
          input.text;
        const [comment] = await tx
          .insert(s.comment)
          .values({
            workspaceId,
            projectId,
            taskId,
            authorId: null,
            bot: 'assistant',
            askedBy: run.requestedBy,
            questionId: run.sourceId,
            body,
            mentions: [],
          })
          .returning();
        const file = await storeBuffer(Buffer.from(body), storageKey);
        stored = true;
        const [attachment] = await tx
          .insert(s.attachment)
          .values({ id, workspaceId, projectId, taskId, name: 'werft-agent-' + run.id + '.md', mime: 'text/markdown', storageKey, ...file })
          .returning();
        await tx.update(r).set({ state: 'review', commentId: comment!.id, attachmentId: id, digest: file.sha256, lease: null }).where(where);
        const event = { scope: { type: 'project' as const, id: projectId }, workspaceId, actorId: null, opId, area: task.areaId, task: taskId };
        await emitEvent(tx, { ...event, type: 'comment.changed', entityId: comment!.id, payload: await dtoOfComment(tx, comment!.id) });
        await emitEvent(tx, { ...event, type: 'attachment.changed', entityId: id, payload: toDto(attachment!) });
        await emitTaskCounts(tx, { workspaceId, projectId, actor: { id: run.requestedBy } }, opId, taskId);
        await notifyRequester('agent_review');
        return { ok: true };
      },
      (body) => (action === 'claim' || action === 'context' ? { retry: true } : body)
    );
    return result.body;
  } catch (e) {
    if (stored) await remove(storageKey).catch(() => undefined);
    throw e;
  }
}
