import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import type { GroupAgentDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { AppError, forbidden, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { notifyInbox } from '../../platform/events.js';
import { conversationAccess } from '../messenger/policy.js';
import { memberIds, memberWhere } from '../messenger/repository.js';
import { policyAllows } from '../policies/rules.js';
import { agent as a } from './schema.js';
import { availability, eligible, online, reserveChat, workerMatch, type ChatWorker } from './chat.js';
import { conflict, dailyStarts, enabled } from './service.js';

const m = s.messengerMessage;
type Group = typeof s.conversation.$inferSelect;

// Only projects shared by the entire group qualify. A lead-only agent may be invoked only by a lead.
async function candidates(tx: Tx, c: Group, userId: string, agentId?: string) {
  const wid = c.workspaceId;
  if (!config.agents || c.kind !== 'group' || !await enabled(tx, wid) || !await policyAllows(wid, 'ai', tx)) return [];
  const ids = await memberIds(tx, wid, c.id);
  if (ids.length < 2 || !ids.includes(userId)) return [];
  const pm = s.projectMember, wm = s.workspaceMember, p = s.project;
  const rows = await tx.select({ id: a.id, user: pm.userId, role: pm.role, project: p.name, leadOnly: a.leadOnly })
    .from(a).innerJoin(p, and(eq(p.id, a.projectId), eq(p.workspaceId, wid)))
    .innerJoin(pm, and(eq(pm.projectId, p.id), eq(pm.workspaceId, wid)))
    .innerJoin(wm, and(eq(wm.workspaceId, wid), eq(wm.userId, pm.userId)))
    .where(and(eligible, eq(a.workspaceId, wid), agentId ? eq(a.id, agentId) : undefined,
      isNull(p.archivedAt), isNull(p.trashedAt), inArray(pm.userId, ids),
      eq(wm.suspended, false), ne(wm.role, 'guest'), ne(pm.role, 'guest'),
      or(eq(pm.role, 'lead'), and(isNull(pm.guestTools), or(isNull(pm.guestAccess), eq(pm.guestAccess, 'edit'))))));
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  return rows.filter(r => r.user === userId && counts.get(r.id) === ids.length && (!r.leadOnly || r.role === 'lead'));
}

export async function groupDirectory(actor: SessionUser, cid: string): Promise<GroupAgentDto[]> {
  return db.transaction(async tx => {
    const { c } = await conversationAccess(actor, cid, tx, true);
    const shared = await candidates(tx, c, actor.id);
    if (!shared.length) return [];
    const agents = await tx.select().from(a).where(and(eligible, inArray(a.id, shared.map(r => r.id))));
    const status = await availability(tx, agents);
    const result: GroupAgentDto[] = [];
    for (const agent of agents) {
      const used = agent.dailyLimit === null ? 0 : (await dailyStarts(tx, c.workspaceId, agent.projectId, agent.id)).get(agent.id) ?? 0;
      result.push({ id: agent.id, name: agent.name, role: agent.role, project: shared.find(r => r.id === agent.id)!.project,
        ...status(agent, used) });
    }
    return result;
  });
}

// Called inside the messenger send transaction with the workspace locked.
export async function reserveGroup(tx: Tx, c: Group, actorId: string, agentId: string, version: number, target?: string) {
  const workspaceId = c.workspaceId;
  if (c.version !== version) conflict();
  const [agent] = await tx.select().from(a).where(and(eligible, eq(a.workspaceId, workspaceId), eq(a.id, agentId))).for('update');
  if (!agent || !(await candidates(tx, c, actorId, agentId)).length) throw forbidden();
  if (!online(agent)) conflict();
  const projectId = agent.projectId;
  if (agent.dailyLimit !== null && ((await dailyStarts(tx, workspaceId, projectId, agentId)).get(agentId) ?? 0) >= agent.dailyLimit) throw forbidden();
  const [pending] = await tx.select({ id: m.id }).from(m).where(and(eq(m.conversationId, c.id), eq(m.agentId, agentId),
    inArray(m.agentState, ['queued', 'running']), gt(m.agentDeadline, new Date()), isNull(m.deletedAt))).limit(1);
  if (pending) conflict();
  const agentJob = randomUUID();
  await reserveChat(tx, agent, actorId, agentJob, true, target);
  await audit(tx, { workspaceId, projectId, actorId, action: 'agent.group.send', target: agentId });
  return { agentJob, agentId, agentName: agent.name, groupVersion: version,
    agentState: 'queued' as const, agentDeadline: new Date(Date.now() + 180000) };
}

export async function groupWork(key: ChatWorker, agentId: string, finish?: { id: string; answer?: string }) {
  const match = and(eq(m.agentId, agentId), typeof key === 'string' ? undefined : eq(m.agentJob, key.id), gt(m.agentDeadline, new Date()), isNull(m.deletedAt),
    finish ? and(eq(m.agentJob, finish.id), eq(m.agentState, 'running')) : eq(m.agentState, 'queued'));
  const [job] = await db.select({ id: m.id, wid: m.workspaceId }).from(m).where(match).orderBy(asc(m.createdAt)).limit(1);
  if (!job) return;
  return db.transaction(async tx => {
    const wid = job.wid;
    await tx.select({ id: s.workspace.id }).from(s.workspace).where(eq(s.workspace.id, wid)).for('update');
    const [agent] = await tx.select().from(a).where(and(eligible, eq(a.workspaceId, wid), eq(a.id, agentId), workerMatch(key))).for('update');
    if (!agent) throw forbidden();
    const [row] = await tx.select().from(m).where(and(match, eq(m.id, job.id), gt(m.agentDeadline, new Date()))).for('update');
    if (!row) return { cancelled: true };
    const [actor] = row.authorId ? await tx.select().from(s.user).where(eq(s.user.id, row.authorId)) : [];
    const cid = row.conversationId;
    const access = actor && await conversationAccess(actor, cid, tx, true).catch((e: unknown) => {
      if (e instanceof AppError) return null;
      throw e;
    });
    const c = access?.c;
    const valid = actor && c && (!agent.apiTarget || online(agent)) && c.workspaceId === wid && c.version === row.groupVersion && row.version === 1 &&
      row.agentName === agent.name && (await candidates(tx, c, actor.id, agentId)).length > 0;
    const where = eq(m.id, row.id);
    if (valid && !finish) {
      await tx.update(m).set({ agentState: 'running', agentDeadline: new Date(Date.now() + 150000) }).where(where);
      // Group questions never inherit a private thread, another group message, or file contents.
      return { chatId: row.agentJob!, question: row.body, previous: [], name: agent.name, role: agent.role,
        ...(typeof key === 'string' ? {} : { instructions: agent.instructions }) };
    }
    const answered = !!(valid && finish?.answer);
    await tx.update(m).set({ agentState: answered ? 'answered' : 'failed' }).where(where);
    if (answered && c && finish?.answer) {
      const seq = c.lastSeq + 1;
      await tx.insert(m).values({ id: randomUUID(), workspaceId: wid, conversationId: cid, seq, authorId: null,
        body: finish.answer, replyToId: row.id, bot: 'assistant', agentName: agent.name, askedBy: row.authorId });
      await tx.update(s.conversation).set({ lastSeq: seq, updatedAt: new Date() }).where(eq(s.conversation.id, cid));
      await tx.update(s.conversationMember).set({ archived: false }).where(memberWhere(wid, cid));
    }
    for (const uid of await memberIds(tx, wid, cid)) await notifyInbox(tx, uid);
    return valid ? { ok: true } : { cancelled: true };
  });
}
