import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { AppError, forbidden, notFound } from '../../app/errors.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { audit } from '../../platform/audit.js';
import { policyAllows } from '../policies/rules.js';
import { requireProject } from '../projects/policy.js';
import { agent as a, agentChat as m, agentUsage } from './schema.js';
import { insertTask } from '../tasks/service.js';
import { getList } from '../tasks/repository.js';
import { taskCondition } from '../access/service.js';
import { enqueueJob } from '../../platform/jobs.js';
import { destinations } from './provider.js';
import { prepareChange, conflict, dailyStarts, enabled, hash, reserveApi, usage } from './service.js';

type Agent = typeof a.$inferSelect;
const thread = (agentId: string, userId: string) => and(eq(m.agentId, agentId), eq(m.userId, userId));
const claimable = and(isNull(a.revoked), isNotNull(a.confirmed), or(isNotNull(a.apiTarget),
  and(isNotNull(a.credential), eq(a.device, 'Werft Codex'))));
export const eligible = and(claimable, or(isNotNull(a.apiTarget), isNotNull(a.chatHeartbeat)));
const providerFor = (agent: Agent) => destinations().find(d => d.target === agent.apiTarget);
export type ChatWorker = string | { target: string; id: string; workspaceId: string };
export const workerMatch = (worker: ChatWorker) => typeof worker === 'string'
  ? and(isNull(a.apiTarget), eq(a.credential, hash(worker)))
  : and(eq(a.workspaceId, worker.workspaceId), eq(a.apiTarget, worker.target));

export async function availability(tx: Tx, agents: Agent[]) {
  const limits = new Map<string, number>();
  for (const agent of agents) {
    if (!agent.apiTarget || limits.has(agent.projectId)) continue;
    const quota = await usage(tx, agent.workspaceId, agent.projectId);
    limits.set(agent.projectId, Math.max(0, quota.limit - quota.used));
  }
  return (agent: Agent, used: number) => {
    const remaining = agent.dailyLimit === null ? null : Math.max(0, agent.dailyLimit - used);
    if (!agent.apiTarget) return { online: online(agent), remaining };
    const provider = providerFor(agent) ?? null;
    return { provider, online: !!provider, remaining: Math.min(remaining ?? Infinity, limits.get(agent.projectId)!) };
  };
}

export const online = (agent: Agent) => agent.apiTarget ? !!providerFor(agent) : !!agent.chatHeartbeat && Date.now() - agent.chatHeartbeat.getTime() < 45000;

async function allowed(tx: Tx, userId: string, projectId: string) {
  const [user] = await tx.select().from(s.user).where(eq(s.user.id, userId));
  if (!user) throw forbidden();
  const { project, role, access } = await requireProject(user, projectId, 'member', tx);
  if (project.archivedAt || project.trashedAt || role === 'guest' || access.stage || access.tools ||
      !await enabled(tx, project.workspaceId) || !await policyAllows(project.workspaceId, 'ai', tx)) throw forbidden();
  return { project, role, access, actor: user };
}

export async function reserveChat(tx: Tx, agent: Agent, actorId: string, id: string, group: boolean, target?: string) {
  const { workspaceId, projectId, id: agentId } = agent;
  const provider = agent.apiTarget ? providerFor(agent) : undefined;
  if ((agent.apiTarget ?? undefined) !== target || (agent.apiTarget && !provider)) throw forbidden();
  if (provider) {
    const { actor, role, access } = await allowed(tx, actorId, projectId);
    await reserveApi(tx, { actor, role, access, workspaceId, projectId, areaId: null }, agentId);
    await enqueueJob(tx, 'agent.chat', { workspaceId, agentId, id, target, group }, { maxAttempts: 1 });
  }
  await tx.insert(agentUsage).values({ id, workspaceId, projectId, agentId, channel: provider ? 'api' : 'codex',
    provider: provider?.host, model: provider?.model, target, revision: false });
}

export async function readChat(userId: string, projectId: string, agentId?: string) {
  return db.transaction(async tx => {
    const { project, role, access } = await allowed(tx, userId, projectId);
    const agents = await tx.select().from(a).where(and(eligible, eq(a.projectId, projectId),
      eq(a.workspaceId, project.workspaceId),
      role === 'lead' ? undefined : eq(a.leadOnly, false), agentId ? eq(a.id, agentId) : undefined));
    if (agentId && !agents.length) throw notFound();
    const rows = agentId ? await tx.select().from(m).where(thread(agentId, userId)).orderBy(desc(m.created)).limit(30) : [];
    const links = rows.flatMap(row => row.taskId ? [row.taskId] : []);
    const visible = new Set(links.length ? (await tx.select({ id: s.task.id }).from(s.task).where(and(
      eq(s.task.projectId, projectId), isNull(s.task.archivedAt), inArray(s.task.id, links), taskCondition(access)
    ))).map(row => row.id) : []);
    const status = await availability(tx, agents);
    const used = await dailyStarts(tx, project.workspaceId, projectId, agentId);
    return {
      project: project.name,
      agents: agents.map(agent => ({ id: agent.id, name: agent.name, role: agent.role, icon: agent.icon,
        startOnAssign: agent.startOnAssign, ruleRevision: agent.ruleRevision, ...status(agent, used.get(agent.id) ?? 0) })),
      messages: rows.reverse().map(({ id, question, answer, state, deadline, taskId }) => ({
        createdTask: !!taskId, taskId: taskId && visible.has(taskId) ? taskId : null,
        id, question, answer, state: (state === 'queued' || state === 'running') && deadline.getTime() <= Date.now() ? 'failed' : state,
      })),
    };
  });
}

export async function writeChat(userId: string, workspaceId: string, projectId: string, agentId: string,
  input: { opId: string; text?: string; clear?: boolean; target?: string }) {
  const kind = input.clear ? 'agent.chat.clear' : 'agent.chat.send';
  return runOperation({ scope: workspaceId, actorId: userId, kind, opId: input.opId, request: { projectId, agentId, input } }, 200, async tx => {
    const { project, role } = await allowed(tx, userId, projectId);
    const [agent] = await tx.select().from(a).where(and(eligible, eq(a.workspaceId, workspaceId),
      eq(a.projectId, projectId), eq(a.id, agentId))).for('update');
    if (!agent || project.workspaceId !== workspaceId || (agent.leadOnly && role !== 'lead')) throw forbidden();
    const own = thread(agentId, userId);
    if (input.clear) await tx.delete(m).where(own);
    else {
      if (!input.text || !online(agent)) conflict();
      if (agent.dailyLimit !== null && ((await dailyStarts(tx, workspaceId, projectId, agentId)).get(agentId) ?? 0) >= agent.dailyLimit) throw forbidden();
      const pending = await tx.select({ id: m.id }).from(m).where(and(own, inArray(m.state, ['queued', 'running']), gt(m.deadline, new Date()))).limit(1);
      if (pending.length) conflict();
      const [row] = await tx.insert(m).values({ agentId, userId, question: input.text, state: 'queued',
        deadline: new Date(Date.now() + 180000) }).returning({ id: m.id });
      await reserveChat(tx, agent, userId, row!.id, false, input.target);
      const old = await tx.select({ id: m.id }).from(m).where(own).orderBy(desc(m.created)).offset(30);
      if (old.length) await tx.delete(m).where(inArray(m.id, old.map(x => x.id)));
    }
    await audit(tx, { workspaceId, projectId, actorId: userId, action: kind, target: agentId });
    return { ok: true };
  });
}

// Never persist chat text in the runner operation journal. An expired claim is not retried.
export async function chatWork(key: ChatWorker, agentId: string, finish?: { id: string; answer?: string }) {
  return db.transaction(async tx => {
    const [agent] = await tx.select().from(a).where(and(claimable, eq(a.id, agentId), workerMatch(key))).for('update');
    if (!agent) throw forbidden();
    if (typeof key === 'string' && (!agent.chatHeartbeat || Date.now() - agent.chatHeartbeat.getTime() > 15000)) {
      await tx.update(a).set({ chatHeartbeat: new Date(), heartbeat: new Date() }).where(eq(a.id, agentId));
    }
    const [row] = await tx.select().from(m).where(and(eq(m.agentId, agentId),
      typeof key === 'string' ? undefined : eq(m.id, key.id), gt(m.deadline, new Date()),
      finish ? and(eq(m.id, finish.id), eq(m.state, 'running')) : eq(m.state, 'queued')))
      .orderBy(asc(m.created)).limit(1).for('update');
    if (!row) return finish ? { cancelled: true } : { idle: true };
    const access = await allowed(tx, row.userId, agent.projectId).catch((e: unknown) => {
      if (e instanceof AppError) return null;
      throw e;
    });
    const match = eq(m.id, row.id);
    if (!access || (agent.apiTarget && !providerFor(agent)) || access.project.workspaceId !== agent.workspaceId || (agent.leadOnly && access.role !== 'lead')) {
      await tx.update(m).set({ state: 'failed' }).where(match);
      return { cancelled: true };
    }
    if (finish) {
      await tx.update(m).set({ state: finish.answer ? 'answered' : 'failed', answer: finish.answer ?? null }).where(match);
      return { ok: true };
    }
    const previous = await tx.select({ question: m.question, answer: m.answer }).from(m)
      .where(and(thread(agentId, row.userId), eq(m.state, 'answered'))).orderBy(desc(m.created)).limit(2);
    await tx.update(m).set({ state: 'running', deadline: new Date(Date.now() + 150000) }).where(match);
    return { chatId: row.id, question: row.question, previous: previous.reverse(), name: agent.name, role: agent.role,
      ...(typeof key === 'string' ? {} : { instructions: agent.instructions }) };
  });
}

export async function createChatTask(userId: string, workspaceId: string, projectId: string, input: {
  opId: string; agentId: string; messageId: string; listId: string; areaId: string | null; title: string; description: string;
  ruleRevision: string | null; startOnAssign: boolean; allowCodex: boolean; target?: string;
}) {
  const { opId, agentId, messageId, listId, areaId, title, description, ruleRevision, startOnAssign, allowCodex } = input;
  return runOperation({ scope: workspaceId, actorId: userId, opId, kind: 'agent.chat.task', request: { projectId, input } }, 200, async tx => {
    const { project, role, access, actor } = await allowed(tx, userId, projectId);
    const [agent] = await tx.select().from(a).where(and(eligible, eq(a.workspaceId, workspaceId),
      eq(a.projectId, projectId), eq(a.id, agentId))).for('update');
    if (!agent || project.workspaceId !== workspaceId || (agent.leadOnly && role !== 'lead')) throw forbidden();
    if (agent.startOnAssign !== startOnAssign || agent.ruleRevision !== ruleRevision) conflict();
    if (startOnAssign && (!online(agent) || (agent.apiTarget ? input.target !== agent.apiTarget || allowCodex : !allowCodex))) throw forbidden();
    const [message] = await tx.select().from(m).where(and(thread(agentId, userId), eq(m.id, messageId),
      eq(m.state, 'answered'))).for('update');
    if (!message) throw notFound();
    if (message.taskId) conflict();
    const list = await getList(tx, projectId, listId, true);
    if (!list || list.areaId !== areaId) conflict();
    const ctx = { actor, workspaceId, projectId, role, access, areaId };
    const task = await insertTask(tx, ctx, opId, { origin: 'content', title, listId, description: description || null });
    await prepareChange({ ctx, taskId: task.id, admin: false }, {
      action: 'assign', agentId, opId, version: task.version, assignmentRevision: null, ruleRevision, startOnAssign, allowCodex, target: input.target,
    }).apply(tx);
    await tx.update(m).set({ taskId: task.id }).where(eq(m.id, messageId));
    return { taskId: task.id };
  });
}
