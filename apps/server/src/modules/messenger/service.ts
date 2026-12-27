import { reserveGroup } from '../agents/groupChat.js';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { mentionsIn } from '@werft/domain';
import type { z } from 'zod';
import type { chatAccessInput, chatReceiptsInput, chatStatusInput, conversationInput, conversationPatch, conversationPrefs, messengerMessageInput, messengerEditInput, messengerReactionInput } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound, versionConflict } from '../../app/errors.js';
import { db, schema as s, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { notifyInbox } from '../../platform/events.js';
import { notify } from '../notifications/service.js';
import { accessRule, conversationAccess, directory, requireChatAdmin, requireChatWorkspace } from './policy.js';
import { memberIds, memberWhere, messageWhere, messages } from './repository.js';
import { afterSend, MENTION } from '../ai/chatMention.js';

export async function wake(tx: Tx, wid: string, cid: string, extra: string[] = []) {
  for (const uid of new Set([...await memberIds(tx, wid, cid), ...extra])) await notifyInbox(tx, uid);
}
// Workgroup lock serializes contact release, group recording and sending against each other.
async function lock(tx: Tx, wid: string) { await tx.select({ id: s.workspace.id }).from(s.workspace).where(eq(s.workspace.id, wid)).for('update'); }
export async function accessOptions(actor: SessionUser, wid: string, uid: string) {
  await requireChatAdmin(actor, wid);
  const people = await db.select({ id: s.user.id, name: s.user.name, kind: s.workspaceMember.role }).from(s.workspaceMember).innerJoin(s.user, eq(s.user.id, s.workspaceMember.userId)).where(eq(s.workspaceMember.workspaceId, wid));
  if (!people.some(p => p.id === uid)) throw notFound();
  const teams = await db.select({ id: s.team.id, name: s.team.name }).from(s.team).where(and(eq(s.team.workspaceId, wid), eq(s.team.archived, false)));
  return { settings: await accessRule(db, wid, uid), people: people.filter(p => p.id !== uid), teams };
}
export async function setAccess(actor: SessionUser, wid: string, uid: string, input: z.infer<typeof chatAccessInput>) {
  await accessOptions(actor, wid, uid);
  return runOperation({ scope: wid, actorId: actor.id, opId: input.opId, kind: 'messenger.access', request: { uid, ...input } }, 200, async tx => {
    await lock(tx, wid); await requireChatAdmin(actor, wid, tx);
    const current = await accessRule(tx, wid, uid); if (current.version !== input.expectedVersion) throw versionConflict(current);
    const next = { ...current, ...input.patch, version: current.version + 1 };
    const people = await tx.select().from(s.workspaceMember).where(eq(s.workspaceMember.workspaceId, wid));
    const teams = await tx.select().from(s.team).where(and(eq(s.team.workspaceId, wid), eq(s.team.archived, false)));
    if (next.userIds.some(id => id === uid || !people.some(p => p.userId === id)) || next.teamIds.some(id => !teams.some(t => t.id === id))) throw badRequest('Bitte nur Personen und Teams dieser Arbeitsgruppe auswählen.');
    await tx.insert(s.chatAccess).values(next).onConflictDoUpdate({ target: [s.chatAccess.workspaceId, s.chatAccess.userId], set: next });
    // Only a personal disability signal, never sharing or chat data in the workspace stream.
    for (const p of people) await notifyInbox(tx, p.userId);
    return next;
  });
}
export async function setStatus(actor: SessionUser, input: z.infer<typeof chatStatusInput>) {
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'messenger.status', request: input }, 200, async tx => {
    await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.id, actor.id)).for('update');
    const [current] = await tx.select().from(s.chatProfile).where(eq(s.chatProfile.userId, actor.id));
    if ((current?.version ?? 0) !== input.expectedVersion) throw versionConflict(current ?? { version: 0, status: 'available' });
    const value = { userId: actor.id, status: input.status, receipts: current?.receipts ?? true, version: (current?.version ?? 0) + 1 };
    await tx.insert(s.chatProfile).values(value).onConflictDoUpdate({ target: s.chatProfile.userId, set: value });
    await notifyInbox(tx, actor.id); return value;
  });
}
/** ADR 0364: Share read confirmations and “writes...” – affects all chats; the others see the change immediately */
export async function setReceipts(actor: SessionUser, input: z.infer<typeof chatReceiptsInput>) {
  return runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'messenger.receipts', request: input }, 200, async tx => {
    await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.id, actor.id)).for('update');
    const [current] = await tx.select().from(s.chatProfile).where(eq(s.chatProfile.userId, actor.id));
    if ((current?.version ?? 0) !== input.expectedVersion) throw versionConflict(current ?? { version: 0, status: 'available', receipts: true });
    const value = { userId: actor.id, status: current?.status ?? 'available', receipts: input.receipts, version: (current?.version ?? 0) + 1 };
    await tx.insert(s.chatProfile).values(value).onConflictDoUpdate({ target: s.chatProfile.userId, set: value });
    const mine = await tx.select({ wid: s.conversationMember.workspaceId, cid: s.conversationMember.conversationId }).from(s.conversationMember).where(eq(s.conversationMember.userId, actor.id));
    const others = mine.length ? await tx.selectDistinct({ id: s.conversationMember.userId }).from(s.conversationMember).where(inArray(s.conversationMember.conversationId, mine.map(m => m.cid))) : [];
    for (const uid of new Set([actor.id, ...others.map(o => o.id)])) await notifyInbox(tx, uid);
    return value;
  });
}
/** ADR 0364: Does this person share read confirmations? (default yes) */
export async function sharesReceipts(q: Tx | typeof db, userId: string) {
  const [p] = await q.select({ r: s.chatProfile.receipts }).from(s.chatProfile).where(eq(s.chatProfile.userId, userId));
  return p?.r ?? true;
}
async function checkPeople(tx: Tx, wid: string, ids: string[]) {
  const d = await directory(tx, wid);
  if (ids.length < 2 || ids.length > 50 || ids.some(a => !d.people.some(p => p.id === a) || ids.some(b => a !== b && !d.pair(a, b)))) throw forbidden('Diese Personen dürfen nicht gemeinsam in einem Chat sein. Prüfe die Chatkontakte.');
}
export async function create(actor: SessionUser, input: z.infer<typeof conversationInput>) {
  const wid = input.workspaceId; await requireChatWorkspace(actor, wid);
  const ids = [...new Set([actor.id, ...input.userIds])].sort();
  if (input.kind === 'direct' && ids.length !== 2 || input.kind === 'group' && !input.name) throw badRequest('Bitte Gesprächspartner beziehungsweise Gruppennamen angeben.');
  return runOperation({ scope: wid, actorId: actor.id, opId: input.opId, kind: 'messenger.create', request: input }, 201, async tx => {
    await lock(tx, wid); await requireChatWorkspace(actor, wid, tx); await checkPeople(tx, wid, ids);
    const directKey = input.kind === 'direct' ? JSON.stringify(ids) : null;
    if (directKey) {
      const [existing] = await tx.select().from(s.conversation).where(and(eq(s.conversation.workspaceId, wid), eq(s.conversation.directKey, directKey)));
      if (existing) {
        await tx.update(s.conversationMember).set({ archived: false }).where(and(memberWhere(wid, existing.id), eq(s.conversationMember.userId, actor.id)));
        await wake(tx, wid, existing.id); return { id: existing.id };
      }
    }
    await tx.insert(s.conversation).values({ id: input.id, workspaceId: wid, kind: input.kind, name: input.name, directKey, ownerId: actor.id });
    await tx.insert(s.conversationMember).values(ids.map(userId => ({ workspaceId: wid, conversationId: input.id, userId })));
    await wake(tx, wid, input.id); return { id: input.id };
  });
}
export async function update(actor: SessionUser, id: string, input: z.infer<typeof conversationPatch>) {
  const { c } = await conversationAccess(actor, id); if (c.kind !== 'group' || c.ownerId !== actor.id) throw forbidden();
  return runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: 'messenger.update', request: { id, ...input } }, 200, async tx => {
    await lock(tx, c.workspaceId); const fresh = (await conversationAccess(actor, id, tx)).c;
    if (fresh.ownerId !== actor.id) throw forbidden(); if (fresh.version !== input.expectedVersion) throw versionConflict(fresh);
    const prev = await memberIds(tx, c.workspaceId, id);
    const ids = input.patch.userIds ? [...new Set([actor.id, ...input.patch.userIds])] : prev;
    if (input.patch.userIds) await checkPeople(tx, c.workspaceId, ids);
    const removed = prev.filter(uid => !ids.includes(uid));
    if (removed.length) await tx.delete(s.conversationMember).where(and(memberWhere(c.workspaceId, id), inArray(s.conversationMember.userId, removed)));
    const added = ids.filter(uid => !prev.includes(uid));
    if (added.length) await tx.insert(s.conversationMember).values(added.map(userId => ({ workspaceId: c.workspaceId, conversationId: id, userId, readSeq: fresh.lastSeq })));
    await tx.update(s.conversation).set({ name: input.patch.name ?? fresh.name, version: fresh.version + 1 }).where(and(eq(s.conversation.workspaceId, c.workspaceId), eq(s.conversation.id, id)));
    await wake(tx, c.workspaceId, id, removed); return { version: fresh.version + 1 };
  });
}
export async function preferences(actor: SessionUser, id: string, input: z.infer<typeof conversationPrefs>) {
  const { c } = await conversationAccess(actor, id);
  return runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: 'messenger.prefs', request: { id, ...input } }, 200, async tx => {
    await conversationAccess(actor, id, tx);
    await tx.update(s.conversationMember).set(input.patch).where(and(memberWhere(c.workspaceId, id), eq(s.conversationMember.userId, actor.id)));
    await notifyInbox(tx, actor.id); return { ok: true };
  });
}
export async function read(actor: SessionUser, id: string, input: { opId: string; seq: number }) {
  const { c } = await conversationAccess(actor, id);
  return runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: 'messenger.read', request: { id, ...input } }, 200, async tx => {
    const fresh = await conversationAccess(actor, id, tx), seq = Math.min(input.seq, fresh.c.lastSeq);
    await tx.update(s.conversationMember).set({ readSeq: sql`greatest(${s.conversationMember.readSeq}, ${seq})` }).where(and(memberWhere(c.workspaceId, id), eq(s.conversationMember.userId, actor.id)));
    await tx.update(s.notification).set({ readAt: new Date() }).where(and(eq(s.notification.workspaceId, c.workspaceId), eq(s.notification.conversationId, id), eq(s.notification.userId, actor.id), sql`exists(select 1 from messenger_message m where m.id = ${s.notification.messageId} and m.seq <= ${seq})`));
    // ADR 0364: who shares read confirmations, awakens the others (read status), otherwise only himself
    if (await sharesReceipts(tx, actor.id)) await wake(tx, c.workspaceId, id); else await notifyInbox(tx, actor.id);
    return { ok: true };
  });
}
export async function send(actor: SessionUser, id: string, input: z.infer<typeof messengerMessageInput>) {
  const { c } = await conversationAccess(actor, id, db, true);
  if (!input.body && !input.attachmentIds.length) throw badRequest('Bitte eine Nachricht schreiben oder eine Datei anhängen.');
  if (input.agent && (c.kind !== 'group' || input.body.length > 1000 || input.attachmentIds.length ||
      input.replyToId || MENTION.test(input.body) || input.body.includes('<@'))) throw forbidden();
  const sent = await runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: 'messenger.send', request: { conversationId: id, ...input } }, 201, async tx => {
    await lock(tx, c.workspaceId); const fresh = (await conversationAccess(actor, id, tx, true)).c;
    const attachments = input.attachmentIds.length ? await tx.select().from(s.messengerAttachment).where(and(eq(s.messengerAttachment.workspaceId, c.workspaceId), eq(s.messengerAttachment.conversationId, id), inArray(s.messengerAttachment.id, input.attachmentIds))).for('update') : [];
    if (attachments.length !== new Set(input.attachmentIds).size || attachments.some(a => a.messageId || a.uploaderId !== actor.id)) throw notFound('Dieser Anhang ist nicht verfügbar.');
    if (input.replyToId) { const [reply] = await tx.select().from(s.messengerMessage).where(and(messageWhere(c.workspaceId, id), eq(s.messengerMessage.id, input.replyToId), isNull(s.messengerMessage.deletedAt))); if (!reply) throw notFound(); }
    const agentFields = input.agent ? await reserveGroup(tx, fresh, actor.id, input.agent.id, input.agent.groupVersion, 'target' in input.agent ? input.agent.target : undefined) : {};
    const seq = fresh.lastSeq + 1;
    await tx.insert(s.messengerMessage).values({ ...agentFields, id: input.id, workspaceId: c.workspaceId, conversationId: id, seq, authorId: actor.id, body: input.body, replyToId: input.replyToId });
    if (attachments.length) await tx.update(s.messengerAttachment).set({ messageId: input.id }).where(and(eq(s.messengerAttachment.workspaceId, c.workspaceId), inArray(s.messengerAttachment.id, attachments.map(a => a.id))));
    await tx.update(s.conversation).set({ lastSeq: seq, updatedAt: new Date() }).where(and(eq(s.conversation.workspaceId, c.workspaceId), eq(s.conversation.id, id)));
    await tx.update(s.conversationMember).set({ archived: false }).where(memberWhere(c.workspaceId, id));
    const members = await tx.select().from(s.conversationMember).where(memberWhere(c.workspaceId, id));
    const mentioned = new Set(mentionsIn(input.body));
    for (const kind of ['mention', 'chat'] as const) await notify(tx, { workspaceId: c.workspaceId, projectId: null, conversationId: id, taskId: null, messageId: input.id, kind, actorId: actor.id, title: c.kind === 'direct' ? 'Direktnachricht' : c.name ?? 'Gruppenchat', userIds: members.filter(m => !m.muted && mentioned.has(m.userId) === (kind === 'mention')).map(m => m.userId) });
    await wake(tx, c.workspaceId, id); return (await messages(tx, c.workspaceId, id)).items.find(m => m.id === input.id)!;
  });
  // ADR 0323: „@KI“ – the assistant answers in the background (only once per message)
  if (!input.agent) afterSend(actor, id, input.id, input.body);
  return sent;
}
export async function changeMessage(actor: SessionUser, cid: string, mid: string, input: z.infer<typeof messengerEditInput>, remove = false) {
  const { c } = await conversationAccess(actor, cid, db, true);
  return runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: remove ? 'messenger.remove' : 'messenger.edit', request: { cid, mid, ...input } }, 200, async tx => {
    await lock(tx, c.workspaceId); await conversationAccess(actor, cid, tx, true);
    const [m] = await tx.select().from(s.messengerMessage).where(and(messageWhere(c.workspaceId, cid), eq(s.messengerMessage.id, mid)));
    if (!m || m.deletedAt) throw notFound(); if (m.authorId !== actor.id) throw forbidden(); if (m.version !== input.expectedVersion) throw versionConflict(m);
    if (!remove && !input.body) throw badRequest('Der Nachrichtentext darf nicht leer sein.');
    await tx.update(s.messengerMessage).set({ ...((m.agentState === 'queued' || m.agentState === 'running') ? { agentState: 'failed' as const, agentDeadline: null } : {}), body: remove ? '' : input.body, editedAt: new Date(), deletedAt: remove ? new Date() : null, version: m.version + 1 }).where(and(messageWhere(c.workspaceId, cid), eq(s.messengerMessage.id, mid)));
    await wake(tx, c.workspaceId, cid); return { version: m.version + 1 };
  });
}
export async function react(actor: SessionUser, cid: string, mid: string, input: z.infer<typeof messengerReactionInput>) {
  const { c } = await conversationAccess(actor, cid, db, true);
  return runOperation({ scope: c.workspaceId, actorId: actor.id, opId: input.opId, kind: 'messenger.react', request: { cid, mid, ...input } }, 200, async tx => {
    await lock(tx, c.workspaceId); await conversationAccess(actor, cid, tx, true);
    const [m] = await tx.select().from(s.messengerMessage).where(and(messageWhere(c.workspaceId, cid), eq(s.messengerMessage.id, mid), isNull(s.messengerMessage.deletedAt))); if (!m) throw notFound();
    if (input.on) await tx.insert(s.messengerReaction).values({ messageId: mid, userId: actor.id, emoji: input.emoji }).onConflictDoNothing();
    else await tx.delete(s.messengerReaction).where(and(eq(s.messengerReaction.messageId, mid), eq(s.messengerReaction.userId, actor.id), eq(s.messengerReaction.emoji, input.emoji)));
    await wake(tx, c.workspaceId, cid); return { ok: true };
  });
}
