import { storeBuffer, remove } from '../../platform/files.js';
import { dtoOfComment, emitTaskCounts } from '../comments/service.js';
import { toDto } from '../attachments/service.js';
import { getProject, projectSettings, toolViewer } from '../projects/repository.js';
import { insertPageWithText } from '../docs/service.js';
import { addLinkTx } from '../links/service.js';
import { assertArea } from '../areas/service.js';
import { nextAgentStart, toolVisible } from '@werft/domain';
import { dailyUtc, followingStart } from './daily.js';
import { meter } from './usage.js';
import { readMention, scopedDraft } from './mentions.js';
import { taskCondition, seesTask, areaCondition } from '../access/service.js';
import { config } from '../../app/config.js';
import { destinations, connectionFor } from './provider.js';
import { enqueueJob } from '../../platform/jobs.js';
import { complete } from '../ai/client.js';
import { gateAiAccess } from '../ai/service.js';
import { policyAllows, requirePolicy } from '../policies/rules.js';
import { emitEvent } from '../../platform/events.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { notInArray, sql, count, gte, and, eq, inArray, isNull, isNotNull, or, desc } from 'drizzle-orm';
import type { AgentAction, AgentPanel, AgentDraftHistory, AgentReviewPreview } from '@werft/contracts';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { audit } from '../../platform/audit.js';
import { forbidden, notFound, versionConflict } from '../../app/errors.js';
import { agentUsage, agent as a, agentRun as r, agentWorkspace as w, taskAgent as ta } from './schema.js';
import type { taskCtx } from '../tasks/routes.js';

export const hash = (v: string) => createHash('sha256').update(v).digest('hex');
type Scope = Pick<Awaited<ReturnType<typeof taskCtx>>, 'ctx'> & { taskId?: string; admin: boolean };
export const active = inArray(r.state, ['queued', 'waiting', 'running', 'review']);
export function conflict(): never {
  throw versionConflict(null);
}
export async function enabled(tx: Tx, ws: string) {
  return (await tx.select().from(w).where(eq(w.workspaceId, ws)).for('share')).length > 0;
}

export async function dailyStarts(q: Tx | typeof db, workspaceId: string, projectId: string, agentId?: string) {
  const u = agentUsage;
  const rows = await q.select({ id: u.agentId, used: count() }).from(u).where(and(
    eq(u.workspaceId, workspaceId), eq(u.projectId, projectId), agentId ? eq(u.agentId, agentId) : undefined,
    gte(u.created, sql`date_trunc('day',now(),'UTC')`)
  )).groupBy(u.agentId);
  return new Map(rows.map(row => [row.id, row.used]));
}

export async function usage(q: Tx | typeof db, workspaceId: string, projectId: string) {
  const log = s.auditLog;
  const [row] = await q
    .select({ used: count() })
    .from(log)
    .where(
      and(
        eq(log.workspaceId, workspaceId),
        eq(log.projectId, projectId),
        eq(log.action, 'agent.api.start'),
        gte(log.at, sql`date_trunc('day',now(),'UTC')`)
      )
    );
  return { used: row?.used ?? 0, limit: config.agentDailyLimit };
}

export async function reserveApi(tx: Tx, ctx: Scope['ctx'], target: string) {
  const { workspaceId, projectId } = ctx;
  const actorId = ctx.actor.id;
  // Serialize budget reservations across profiles and server processes.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'agent-budget:' + projectId}))`);
  const quota = await usage(tx, workspaceId, projectId);
  if (quota.used >= quota.limit) throw forbidden();
  await gateAiAccess(ctx);
  await audit(tx, { workspaceId, projectId, actorId, action: 'agent.api.start', target });
}

// Commit the reservation before contacting the provider. Transaction retries must never repeat an external call.
export async function testConnection({ ctx, admin }: Scope, input: { opId: string; target: string }) {
  const { workspaceId, projectId } = ctx;
  if (!admin) throw forbidden();
  const reservation = await runOperation(
    { scope: workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'agent.test', request: { projectId, input } },
    200,
    async (tx) => {
      const dest = destinations().find((x) => x.target === input.target);
      if (!(await enabled(tx, workspaceId)) || dest?.target !== input.target) throw forbidden();
      await reserveApi(tx, ctx, projectId);
      await audit(tx, { workspaceId, projectId, actorId: ctx.actor.id, action: 'agent.test', target: projectId });
      const [row] = await tx
        .insert(agentUsage)
        .values({ workspaceId, projectId, channel: 'api', provider: dest.host, model: dest.model, target: dest.target, revision: false })
        .returning({ id: agentUsage.id });
      return { id: row!.id };
    }
  );
  if (reservation.replayed) conflict();
  const conn = connectionFor(input.target);
  if (!conn) conflict();
  try {
    await complete('Reply with OK.', 'Connection test', 64, conn, meter(workspaceId, reservation.body.id));
    return { connected: true };
  } catch {
    return { connected: false };
  }
}

async function allowsDocument(q: Tx | typeof db, ctx: Scope['ctx']) {
  const project = await getProject(q, ctx.projectId);
  return !!project && project.workspaceId === ctx.workspaceId && !project.archivedAt && !project.trashedAt &&
    projectSettings(project).tools.includes('docs') && toolVisible('docs', toolViewer(ctx.role, ctx.access));
}

export async function panel({ ctx, taskId, admin }: Scope): Promise<AgentPanel> {
  const { workspaceId, projectId } = ctx;
  const on = !!(await db.select().from(w).where(eq(w.workspaceId, workspaceId)))[0];
  const agents = on
    ? await db
        .select()
        .from(a)
        .where(and(eq(a.workspaceId, workspaceId), eq(a.projectId, projectId), isNull(a.revoked)))
    : [];
  const starts = agents.length ? await dailyStarts(db, workspaceId, projectId) : new Map<string, number>();
  const aiAllowed = on && (await policyAllows(workspaceId, 'ai'));
  const providers = aiAllowed
      ? destinations().filter((p) => admin || !p.local || agents.some((x) => x.apiTarget === p.target && x.confirmed))
      : [];
  const fields = { agentId: ta.agentId, revision: ta.revision, nextStart: ta.nextStart, schedule: ta.schedule, skipped: ta.skipped };
  const assignments = and(eq(ta.workspaceId, workspaceId), eq(ta.projectId, projectId));
  const [assignment] = on && taskId
    ? await db.select(fields).from(ta).where(and(assignments, eq(ta.taskId, taskId)))
    : [];
  const schedules = on && admin && !taskId
    ? await db.select({ ...fields, taskId: ta.taskId, title: s.task.title, version: s.task.version, completedAt: s.task.completedAt })
        .from(ta)
        .innerJoin(s.task, and(eq(s.task.id, ta.taskId), eq(s.task.projectId, ta.projectId)))
        .where(and(assignments, isNull(s.task.archivedAt), taskCondition(ctx.access), or(isNotNull(ta.nextStart), isNotNull(ta.schedule))))
        .orderBy(ta.nextStart, s.task.title, ta.taskId)
    : [];
  // Reviews must remain reachable even when newer runs fill the history window.
  const reviews = on && !taskId
    ? await db.select({
        id: r.id, taskId: r.taskId, title: s.task.title, name: a.name, created: r.created,
        mine: sql<boolean>`${r.requestedBy} = ${ctx.actor.id}`, stale: sql<boolean>`${s.task.version} <> ${r.version}`,
      }).from(r)
        .innerJoin(a, eq(a.id, r.agentId))
        .innerJoin(s.task, and(eq(s.task.id, r.taskId), eq(s.task.projectId, r.projectId)))
        .where(and(eq(r.workspaceId, workspaceId), eq(r.projectId, projectId), eq(r.state, 'review'), eq(r.requestedBy, ctx.actor.id),
          isNull(s.task.archivedAt), taskCondition(ctx.access)))
        .orderBy(r.created, r.id)
    : [];
  const history = await db
    .select({ run: r, name: a.name, title: s.task.title, areaId: s.task.areaId, pageId: s.docPage.id })
    .from(r)
    .leftJoin(s.docPage, and(eq(s.docPage.id, r.documentId), eq(s.docPage.projectId, projectId),
      eq(s.docPage.workspaceId, workspaceId), isNull(s.docPage.archivedAt), areaCondition(ctx.access, s.docPage.areaId)))
    .innerJoin(a, eq(a.id, r.agentId))
    .innerJoin(s.task, and(eq(s.task.id, r.taskId), eq(s.task.projectId, r.projectId)))
    .where(
      and(
        eq(r.workspaceId, workspaceId),
        eq(r.projectId, projectId),
        taskId ? eq(r.taskId, taskId) : undefined,
        or(eq(r.requestedBy, ctx.actor.id), notInArray(r.state, ['review', 'rejected'])),
        isNull(s.task.archivedAt),
        taskCondition(ctx.access)
      )
    )
    .orderBy(desc(active), desc(r.created), desc(r.id))
    .limit(taskId ? 10 : 200);
  const docs = on && history.some(({ run }) => run.state === 'accepted' && run.requestedBy === ctx.actor.id)
    && await allowsDocument(db, ctx);
  const selected = agents.find((x) => x.id === assignment?.agentId);
  let mention: AgentPanel['mention'] = null;
  if (taskId && selected?.confirmed) {
    const scope = { workspaceId, projectId, taskId, agentId: selected.id, requestedBy: ctx.actor.id };
    const source = await readMention(db, scope, selected.name);
    if (source) mention = { ...source, draftId: (await scopedDraft(db, scope, 'accepted'))?.id ?? null };
  }
  return {
    mention,
    reviews: reviews.map(row => ({ ...row, created: row.created.toISOString() })),
    schedules: schedules.map(({ completedAt, nextStart, ...row }) => ({
      ...row, completed: !!completedAt, nextStart: nextStart?.toISOString() ?? null,
    })),
    assignment: assignment ? { ...assignment, nextStart: assignment.nextStart?.toISOString() ?? null } : null,
    usage: (on && admin) || agents.some((x) => x.apiTarget) ? await usage(db, workspaceId, projectId) : null,
    provider: providers.find((p) => !p.local) ?? null,
    providers,
    admin,
    enabled: on,
    agents: agents
      .filter((x) => admin || x.confirmed)
      .map((x) => ({
        id: x.id,
        name: x.name,
        icon: x.icon,
        role: x.role,
        dailyLimit: x.dailyLimit,
        today: starts.get(x.id) ?? 0,
        leadOnly: x.leadOnly,
        ruleRevision: x.ruleRevision,
        startOnAssign: x.startOnAssign,
        canStart: aiAllowed && (!x.leadOnly || ctx.role === 'lead'),
        heartbeat: x.apiTarget ? null : (x.heartbeat?.toISOString() ?? null),
        expired: !x.confirmed && x.expires.getTime() <= Date.now(),
        target: x.apiTarget,
        instructions: admin ? x.instructions : null,
        confirmed: !!x.confirmed,
        mcp: x.device === 'Werft MCP',
        codex: x.device === 'Werft Codex',
        device: admin ? x.device : null,
        fingerprint: admin ? (x.credential?.slice(0, 10) ?? null) : null,
        online: !!x.heartbeat && Date.now() - x.heartbeat.getTime() < 45000,
      })),
    runs: history.map(({ run, name, title, areaId, pageId }) => ({
      document: docs && run.state === 'accepted' && run.requestedBy === ctx.actor.id
        ? { areaId, created: !!run.documentId, pageId } : undefined,
      taskId: run.taskId,
      title,
      agentId: run.agentId,
      created: run.created.toISOString(),
      id: run.id,
      state: run.state,
      scheduled: run.scheduled,
      automatic: run.automatic,
      failure: run.failure,
      revision: !!run.feedback,
      version: run.version,
      name,
      question: taskId && run.requestedBy === ctx.actor.id ? run.question : null,
      mine: run.requestedBy === ctx.actor.id,
    })),
  };
}

async function readResult(tx: Tx, run: typeof r.$inferSelect) {
  if (run.state !== 'accepted') {
    return run.privateBody && run.commentId && hash(run.privateBody) === run.digest
      ? { id: run.commentId, body: run.privateBody } : null;
  }
  if (!run.attachmentId || !run.commentId || !run.digest) return null;
  const [file] = await tx
    .select()
    .from(s.attachment)
    .where(
      and(
        eq(s.attachment.id, run.attachmentId),
        eq(s.attachment.taskId, run.taskId),
        eq(s.attachment.workspaceId, run.workspaceId),
        eq(s.attachment.projectId, run.projectId),
        isNull(s.attachment.deletedAt),
        eq(s.attachment.sha256, run.digest)
      )
    )
    .for('share');
  const [comment] = await tx
    .select()
    .from(s.comment)
    .where(and(eq(s.comment.id, run.commentId), eq(s.comment.taskId, run.taskId),
      eq(s.comment.workspaceId, run.workspaceId), eq(s.comment.projectId, run.projectId), isNull(s.comment.deletedAt), eq(s.comment.version, 1)))
    .for('share');
  if (!file || !comment || comment.bot !== 'assistant' || hash(comment.body) !== run.digest) return null;
  return comment;
}

async function verifyResult(tx: Tx, run: typeof r.$inferSelect) {
  const comment = await readResult(tx, run);
  if (!comment) conflict();
  return comment;
}

async function previousBody(tx: Tx, run: typeof r.$inferSelect) {
  if (!run.draftId) return null;
  const [parent] = await tx.select().from(r).where(and(
    eq(r.commentId, run.draftId), eq(r.state, 'rejected'), eq(r.version, run.version),
    eq(r.workspaceId, run.workspaceId), eq(r.projectId, run.projectId), eq(r.taskId, run.taskId),
    eq(r.agentId, run.agentId), eq(r.requestedBy, run.requestedBy)
  )).for('share');
  return parent ? (await readResult(tx, parent))?.body ?? null : null;
}

export async function draftHistory({ ctx, taskId }: Scope, runId: string): Promise<AgentDraftHistory> {
  if (!taskId) throw notFound();
  return db.transaction(async tx => {
    if (!(await enabled(tx, ctx.workspaceId))) throw notFound();
    const scope = and(eq(r.workspaceId, ctx.workspaceId), eq(r.projectId, ctx.projectId),
      eq(r.taskId, taskId), eq(r.requestedBy, ctx.actor.id));
    const [head] = await tx.select({ version: r.version, agentId: r.agentId }).from(r)
      .innerJoin(s.task, and(eq(s.task.id, r.taskId), eq(s.task.projectId, r.projectId)))
      .where(and(scope, eq(r.id, runId), inArray(r.state, ['review', 'accepted', 'rejected']),
        isNull(s.task.archivedAt), taskCondition(ctx.access))).for('share');
    if (!head) throw notFound();

    // Load eligible artifacts in one query, then follow only explicit revision links.
    const c = s.comment;
    const f = s.attachment;
    const rows = await tx.select({
      id: r.id, state: r.state, feedback: r.feedback, created: r.created, draftId: r.draftId,
      commentId: r.commentId, body: sql<string | null>`case when ${r.state} = 'accepted' then ${c.body} else ${r.privateBody} end`, digest: r.digest,
    }).from(r)
      .leftJoin(c, and(eq(c.id, r.commentId), eq(c.taskId, r.taskId), eq(c.projectId, r.projectId),
        eq(c.workspaceId, r.workspaceId), eq(c.version, 1), eq(c.bot, 'assistant'), isNull(c.deletedAt)))
      .leftJoin(f, and(eq(f.id, r.attachmentId), eq(f.taskId, r.taskId), eq(f.projectId, r.projectId),
        eq(f.workspaceId, r.workspaceId), eq(f.sha256, r.digest), isNull(f.deletedAt)))
      .where(and(scope, eq(r.agentId, head.agentId), eq(r.version, head.version),
        or(notInArray(r.state, ['accepted']), isNotNull(f.id)),
        or(eq(r.id, runId), eq(r.state, 'rejected'))));
    const parents = new Map(rows.map(row => [row.commentId, row]));
    const versions: AgentDraftHistory['versions'] = [];
    let row = rows.find(item => item.id === runId);
    while (row && row.body && hash(row.body) === row.digest) {
      const { state, body, feedback, created, draftId } = row;
      if (state !== 'rejected' && (versions.length || (state !== 'accepted' && state !== 'review'))) break;
      versions.push({ state, body, feedback, created: created.toISOString() });
      if (!feedback) return { versions, incomplete: false };
      parents.delete(row.commentId);
      row = draftId ? parents.get(draftId) : undefined;
    }
    if (!versions.length) conflict();
    return { versions, incomplete: true };
  });
}

export async function reviewBody({ ctx, taskId }: Scope, runId: string): Promise<AgentReviewPreview> {
  if (!taskId) throw notFound();
  return db.transaction(async tx => {
    if (!(await enabled(tx, ctx.workspaceId))) throw notFound();
    const [run] = await tx.select().from(r).where(and(
      eq(r.id, runId), eq(r.taskId, taskId), eq(r.workspaceId, ctx.workspaceId),
      eq(r.projectId, ctx.projectId), eq(r.requestedBy, ctx.actor.id), eq(r.state, 'review')
    )).for('share');
    if (!run) throw notFound();
    const [task] = await tx.select({ version: s.task.version }).from(s.task).where(and(
      eq(s.task.id, taskId), eq(s.task.projectId, ctx.projectId), isNull(s.task.archivedAt), taskCondition(ctx.access)
    )).for('share');
    if (!task || task.version !== run.version) conflict();
    const [assignment] = await tx.select({ revision: ta.revision }).from(ta).where(and(
      eq(ta.workspaceId, ctx.workspaceId), eq(ta.projectId, ctx.projectId), eq(ta.taskId, taskId)
    ));
    return {
      body: (await verifyResult(tx, run)).body,
      ...(run.feedback ? { previousBody: await previousBody(tx, run) } : {}),
      agentId: run.agentId, version: run.version, assignmentRevision: assignment?.revision ?? null,
    };
  });
}

async function publish(tx: Tx, run: typeof r.$inferSelect, body: string, area: string | null, opId: string, id: string) {
  const { workspaceId, projectId, taskId, requestedBy, commentId } = run;
  if (!commentId) conflict();
  const storageKey = workspaceId + '/' + id;
  const file = await storeBuffer(Buffer.from(body), storageKey);
  await tx.insert(s.comment).values({ id: commentId, workspaceId, projectId, taskId, authorId: null,
    bot: 'assistant', askedBy: requestedBy, questionId: run.sourceId, body, mentions: [] });
  const [attachment] = await tx.insert(s.attachment).values({
    id, workspaceId, projectId, taskId, name: 'werft-agent-' + run.id + '.md', mime: 'text/markdown', storageKey, ...file,
  }).returning();
  await tx.update(r).set({ state: 'accepted', privateBody: null, attachmentId: id }).where(eq(r.id, run.id));
  const event = { scope: { type: 'project' as const, id: projectId }, workspaceId, actorId: requestedBy, opId, area, task: taskId };
  await emitEvent(tx, { ...event, type: 'comment.changed', entityId: commentId, payload: await dtoOfComment(tx, commentId) });
  await emitEvent(tx, { ...event, type: 'attachment.changed', entityId: id, payload: toDto(attachment!) });
  await emitTaskCounts(tx, { workspaceId, projectId, actor: { id: requestedBy } }, opId, taskId);
}

export async function change(scope: Scope, input: AgentAction, due?: Date) {
  // Only the final transaction attempt can have committed its file.
  const pending: string[] = [];
  const { operation, apply } = prepareChange(scope, input, due, pending);
  try {
    const result = await runOperation<{ code?: string; agentId?: string }>(operation, 200, apply, () => ({}));
    if (!result.replayed) pending.pop();
    return result;
  } finally {
    for (const key of pending) await remove(key).catch(() => undefined);
  }
}

// A task created from chat must be assigned in the same transaction as its creation.
export function prepareChange({ ctx, taskId, admin }: Scope, input: AgentAction, due?: Date, pending: string[] = []) {
  const { workspaceId, projectId } = ctx;
  const { action, opId, agentId, runId } = input;
  const actorId = ctx.actor.id;
  const management = ['assignmentRule', 'enable', 'disable', 'createApi', 'pair', 'confirm', 'revoke', 'profile'].includes(action);
  if (management && !admin) throw forbidden();
  if (!management && !taskId) throw notFound();
  const profile = { dailyLimit: input.dailyLimit, icon: input.icon ?? 'bot', role: input.role ?? '', leadOnly: input.leadOnly ?? false };
  const kind = due ? 'agent.scheduled' : 'agent.' + action;
  return {
    operation: { scope: workspaceId, actorId, opId, kind, request: { projectId, taskId, input } },
    apply: async (tx: Tx) => {
      await audit(tx, {
        workspaceId, projectId, actorId, action: kind, target: runId ?? agentId ?? taskId,
        detail: action === 'assignmentRule' ? { startOnAssign: input.startOnAssign } : undefined,
      });
      if (taskId)
        await emitEvent(tx, {
          scope: { type: 'project', id: projectId },
          workspaceId,
          actorId,
          opId,
          type: 'task.agents',
          entityId: taskId,
          area: ctx.areaId,
          task: taskId,
        });
      if (action === 'enable') {
        await tx.insert(w).values({ workspaceId }).onConflictDoNothing();
        return {};
      }
      if (action === 'disable') {
        await tx.delete(ta).where(eq(ta.workspaceId, workspaceId));
        await tx.delete(w).where(eq(w.workspaceId, workspaceId));
        await tx.update(a).set({ revoked: new Date(), credential: null, codeHash: null }).where(eq(a.workspaceId, workspaceId));
        await tx
          .update(r)
          .set({ state: 'cancelled' })
          .where(and(eq(r.workspaceId, workspaceId), active));
        return {};
      }
      if (!(await enabled(tx, workspaceId))) throw forbidden();
      if (action === 'document') {
        if (!taskId || !runId || !input.documentTitle || !(await allowsDocument(tx, ctx))) throw forbidden();
        const [run] = await tx.select().from(r).where(and(eq(r.id, runId), eq(r.taskId, taskId),
          eq(r.workspaceId, workspaceId), eq(r.projectId, projectId), eq(r.requestedBy, actorId))).for('update');
        if (!run) throw notFound();
        if (run.state !== 'accepted') conflict();
        if (run.documentId) return {};
        const [task] = await tx.select().from(s.task).where(and(eq(s.task.id, taskId), eq(s.task.projectId, projectId),
          isNull(s.task.archivedAt), taskCondition(ctx.access))).for('share');
        if (!task || task.areaId !== input.documentArea || task.areaId !== ctx.areaId) conflict();
        const areaId = await assertArea(tx, ctx, task.areaId);
        const result = await verifyResult(tx, run);
        // The runner prefixes the generated Markdown with its attribution line.
        const body = result.body.replace(/^[\s\S]*? · (?:API|Codex|MCP|Mock)\n/, '');
        const pageId = await insertPageWithText(tx, ctx, opId, { title: input.documentTitle, body, areaId });
        await addLinkTx(tx, ctx, opId, { kind: 'task', id: taskId }, { kind: 'page', id: pageId }, [areaId, areaId], true);
        await tx.update(r).set({ documentId: pageId }).where(eq(r.id, run.id));
        return {};
      }
      if (action === 'createApi' && input.name && input.instructions) {
        const provider = destinations().find((x) => x.target === input.target);
        if (!provider || provider.target !== input.target || !(await policyAllows(workspaceId, 'ai', tx))) throw forbidden();
        await tx.insert(a).values({
          workspaceId,
          projectId,
          name: input.name,
          ...profile,
          apiTarget: provider.target,
          instructions: input.instructions,
          expires: new Date(),
          confirmed: new Date(),
        });
        return {};
      }
      if (action === 'pair' && input.name) {
        const code = randomBytes(8).toString('hex');
        const [paired] = await tx
          .insert(a)
          .values({ workspaceId, projectId, name: input.name, ...profile, codeHash: hash(code), expires: new Date(Date.now() + 300000) })
          .returning({ id: a.id });
        return { code, agentId: paired!.id };
      }
      if (agentId) {
        const match = and(eq(a.workspaceId, workspaceId), eq(a.projectId, projectId), eq(a.id, agentId), isNull(a.revoked));
        const [agent] = await tx.select().from(a).where(match).for('update');
        if (!agent) throw notFound();
        if (action === 'schedule') {
          if (!admin || !taskId || !input.assignmentRevision || (input.dailyAt === undefined) === (input.schedule === undefined)) throw forbidden();
          const schedule = input.schedule ?? (input.dailyAt ? dailyUtc(input.dailyAt) : null);
          if (input.paused && !schedule) throw forbidden();
          const nextStart = schedule && !input.paused ? nextAgentStart(schedule) : null;
          if (nextStart) {
            await requirePolicy(workspaceId, 'ai', tx);
            if (!agent.confirmed || (agent.leadOnly && ctx.role !== 'lead')) throw forbidden();
            if (agent.apiTarget && (agent.apiTarget !== input.target || !destinations().some(d => d.target === agent.apiTarget))) throw forbidden();
            if (agent.device === 'Werft MCP' && !input.allowMcp) throw forbidden();
            if (agent.device === 'Werft Codex' && !input.allowCodex) throw forbidden();
            const [task] = await tx.select().from(s.task).where(and(eq(s.task.id, taskId), eq(s.task.projectId, projectId))).for('update');
            if (!task || task.completedAt || task.archivedAt || task.version !== input.version || !seesTask(ctx.access, task)) conflict();
          }
          const updated = await tx.update(ta).set({
            schedule, nextStart, scheduledBy: nextStart ? actorId : null, skipped: false, revision: randomUUID(),
          }).where(and(eq(ta.taskId, taskId), eq(ta.projectId, projectId), eq(ta.workspaceId, workspaceId),
            eq(ta.agentId, agentId), eq(ta.revision, input.assignmentRevision))).returning();
          if (!updated.length) conflict();
          return {};
        }
        if (action === 'profile') {
          if (input.leadOnly === undefined || !input.icon || input.role === undefined) throw forbidden();
          if (input.dailyLimit !== undefined && (input.previousLimit ?? null) !== agent.dailyLimit) conflict();
          await tx.update(a).set(profile).where(match);
          if (!agent.leadOnly && profile.leadOnly) {
            const members = s.projectMember;
            const leads = tx
              .select({ id: members.userId })
              .from(members)
              .where(and(eq(members.projectId, projectId), eq(members.role, 'lead')));
            await tx
              .update(r)
              .set({ state: 'cancelled' })
              .where(
                and(
                  eq(r.workspaceId, workspaceId),
                  eq(r.agentId, agentId),
                  notInArray(r.requestedBy, leads),
                  inArray(r.state, ['queued', 'waiting', 'running'])
                )
              );
          }
          return {};
        }
        if (action === 'confirm') {
          if (!agent.credential || agent.confirmed || agent.expires.getTime() <= Date.now()) conflict();
          await tx.update(a).set({ confirmed: new Date() }).where(match);
          return {};
        }
        if (action === 'revoke') {
          await tx.delete(ta).where(and(eq(ta.workspaceId, workspaceId), eq(ta.agentId, agentId)));
          await tx.update(a).set({ revoked: new Date(), credential: null, codeHash: null }).where(match);
          await tx
            .update(r)
            .set({ state: 'cancelled' })
            .where(and(eq(r.agentId, agentId), active));
          return {};
        }
        if (action === 'assignmentRule') {
          if (input.startOnAssign) await requirePolicy(workspaceId, 'ai', tx);
          if (!agent.confirmed || input.startOnAssign === undefined) throw forbidden();
          if (input.ruleRevision !== agent.ruleRevision || input.startOnAssign === agent.startOnAssign) conflict();
          if (
            input.startOnAssign &&
            agent.apiTarget &&
            (input.target !== agent.apiTarget || !connectionFor(agent.apiTarget) || !(await policyAllows(workspaceId, 'ai', tx)))
          )
            throw forbidden();
          await tx.update(a).set({ startOnAssign: input.startOnAssign, ruleRevision: randomUUID() }).where(match);
          return {};
        }
        if ((action === 'assign' || action === 'unassign' || action === 'start') && taskId && agent.confirmed) {
          if (agent.leadOnly && ctx.role !== 'lead') throw forbidden();
          const automatic = action === 'assign' && agent.startOnAssign;
          if (action === 'assign') {
            if (input.mention || input.revision || (input.ruleRevision ?? null) !== agent.ruleRevision) conflict();
            if (automatic && (!agent.ruleRevision || input.startOnAssign !== true)) conflict();
          }
          const starting = automatic || action === 'start';
          const dest = starting && agent.apiTarget ? destinations().find((x) => x.target === agent.apiTarget) : null;
          if (starting) {
            await requirePolicy(workspaceId, 'ai', tx);
            // The profile row is locked until the usage entry commits, even across tasks.
            if (agent.dailyLimit !== null) {
              const used = (await dailyStarts(tx, workspaceId, projectId, agentId)).get(agentId) ?? 0;
              if (used >= agent.dailyLimit) throw forbidden();
            }
            if (agent.apiTarget) {
              if (agent.apiTarget !== input.target || dest?.target !== agent.apiTarget) throw forbidden();
              await reserveApi(tx, ctx, agentId);
            }
            if (agent.device === 'Werft MCP' && !input.allowMcp) throw forbidden();
            if (agent.device === 'Werft Codex' && !input.allowCodex) throw forbidden();
          }
          const [task] = await tx
            .select()
            .from(s.task)
            .where(and(eq(s.task.id, taskId), eq(s.task.projectId, projectId), isNull(s.task.archivedAt)))
            .for('update');
          if (!task || task.version !== input.version || !seesTask(ctx.access, task)) conflict();
          let assigned: typeof ta.$inferSelect | undefined;
          if (action !== 'start') {
            const scope = and(eq(ta.workspaceId, workspaceId), eq(ta.projectId, projectId), eq(ta.taskId, taskId));
            const [previous] = await tx
              .select({ revision: ta.revision, id: a.id, leadOnly: a.leadOnly })
              .from(ta)
              .innerJoin(a, eq(a.id, ta.agentId))
              .where(scope);
            if ((previous?.revision ?? null) !== input.assignmentRevision) conflict();
            if (previous?.leadOnly && ctx.role !== 'lead') throw forbidden();
            if (
              (
                await tx
                  .select({ id: r.id })
                  .from(r)
                  .where(and(eq(r.projectId, projectId), eq(r.taskId, taskId), active))
              ).length
            )
              conflict();
            if (action === 'unassign' && previous?.id !== agentId) conflict();
            if (action === 'assign' && previous?.id === agentId) conflict();
            if (previous) await tx.delete(ta).where(scope);
            if (action === 'assign') await tx.insert(ta).values({ workspaceId, projectId, taskId, agentId });
            if (!automatic) return {};
            await audit(tx, {
              workspaceId,
              projectId,
              actorId,
              action: 'agent.start.assignment',
              target: taskId,
              detail: { agentId, ruleRevision: agent.ruleRevision },
            });
          } else {
            [assigned] = await tx
              .select()
              .from(ta)
              .where(and(eq(ta.workspaceId, workspaceId), eq(ta.projectId, projectId), eq(ta.taskId, taskId)));
            if (assigned && assigned.agentId !== agentId) conflict();
            if (input.assignmentRevision !== undefined && input.assignmentRevision !== (assigned?.revision ?? null)) conflict();
          }
          if (due) {
            if (!admin || task.completedAt || !assigned || assigned.scheduledBy !== actorId || assigned.nextStart?.getTime() !== due.getTime()) conflict();
            const advanced = await tx.update(ta).set({ nextStart: followingStart(assigned.schedule, due), skipped: false })
              .where(and(eq(ta.taskId, taskId), eq(ta.revision, assigned.revision), eq(ta.nextStart, due))).returning();
            if (!advanced.length) conflict();
          }
          const source = input.mention;
          let draftId = source?.draftId;
          if (input.revision) {
            if (source || input.assignmentRevision === undefined) conflict();
            // The task lock serializes new starts. Never branch from an older review.
            const [parent] = await tx
              .select()
              .from(r)
              .where(and(eq(r.workspaceId, workspaceId), eq(r.projectId, projectId), eq(r.taskId, taskId)))
              .orderBy(desc(r.created), desc(r.id))
              .limit(1)
              .for('update');
            if (
              !parent ||
              parent.id !== input.revision.runId ||
              parent.agentId !== agentId ||
              parent.version !== task.version ||
              (parent.state !== 'review' && (input.revision.requireReview || parent.state !== 'rejected'))
            )
              conflict();
            if (parent.requestedBy !== actorId) throw forbidden();
            draftId = (await verifyResult(tx, parent)).id;
            if (parent.state === 'review') await tx.update(r).set({ state: 'rejected' }).where(eq(r.id, parent.id));
          }
          if (source) {
            if (!assigned || assigned.revision !== input.assignmentRevision) conflict();
            const scope = { workspaceId, projectId, taskId, agentId, requestedBy: actorId };
            const latest = await readMention(tx, scope, agent.name);
            if (latest?.id !== source.id || latest.version !== source.version) conflict();
            if (source.draftId && (await scopedDraft(tx, scope, 'accepted'))?.id !== source.draftId) conflict();
          }
          const rows = await tx
            .insert(r)
            .values({
              workspaceId,
              projectId,
              taskId,
              agentId,
              requestedBy: actorId,
              scheduled: !!due,
              automatic,
              sourceId: source?.id,
              sourceVersion: source?.version,
              draftId,
              feedback: input.revision?.feedback,
              version: task.version,
              state: 'queued',
            })
            .onConflictDoNothing()
            .returning();
          if (!rows.length) conflict();
          await tx.insert(agentUsage).values({
            id: rows[0]!.id,
            workspaceId,
            projectId,
            agentId,
            channel: agent.apiTarget ? 'api' : agent.device === 'Werft Codex' ? 'codex' : 'runner',
            provider: dest?.host,
            model: dest?.model,
            target: dest?.target,
            automatic,
            revision: !!input.revision,
          });
          if (agent.apiTarget) await enqueueJob(tx, 'agent.draft', { workspaceId, agentId, runId: rows[0]!.id }, { maxAttempts: 1 });
          return {};
        }
      }
      if (!runId || !taskId) throw notFound();
      const match = and(eq(r.id, runId), eq(r.workspaceId, workspaceId), eq(r.projectId, projectId), eq(r.taskId, taskId), active);
      const [run] = await tx.select().from(r).where(match).for('update');
      if (!run) conflict();
      if (run.requestedBy !== actorId && !(admin && action === 'cancel')) throw forbidden();
      if (action === 'cancel') await tx.update(r).set({ state: 'cancelled' }).where(match);
      else {
        const [task] = await tx
          .select()
          .from(s.task)
          .where(and(eq(s.task.id, taskId), eq(s.task.projectId, projectId), isNull(s.task.archivedAt)))
          .for('update');
        if (!task || task.version !== run.version) conflict();
        if (action === 'answer') await requirePolicy(workspaceId, 'ai', tx);
        if (action === 'answer' && run.state === 'waiting' && input.answer)
          await tx.update(r).set({ state: 'queued', answer: input.answer }).where(match);
        else if ((action === 'accept' || action === 'reject') && run.state === 'review') {
          const draft = await verifyResult(tx, run);
          if (action === 'reject') await tx.update(r).set({ state: 'rejected' }).where(match);
          else {
            const id = randomUUID();
            pending.push(workspaceId + '/' + id);
            await publish(tx, run, draft.body, task.areaId, opId, id);
          }
        } else conflict();
      }
      return {};
    },
  };
}
