import { seesTool } from '../access/service.js';
import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { ChatContactDto, ConversationDto, MessengerInboxDto, MessengerMessageDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { db, schema as s } from '../../platform/db/index.js';
import { projectAccess } from '../projects/policy.js';
import { activeChatUser, directory, visibleConversation, type Q } from './policy.js';
import { statusOf } from './presence.js';

export const memberWhere = (wid: string, cid: string) => and(eq(s.conversationMember.workspaceId, wid), eq(s.conversationMember.conversationId, cid));
export const messageWhere = (wid: string, cid: string) => and(eq(s.messengerMessage.workspaceId, wid), eq(s.messengerMessage.conversationId, cid));
export async function memberIds(q: Q, wid: string, cid: string) {
  return (await q.select({ id: s.conversationMember.userId }).from(s.conversationMember).where(memberWhere(wid, cid))).map(r => r.id);
}
export async function contacts(q: Q, wid: string, uid: string): Promise<ChatContactDto[]> {
  const d = await directory(q, wid);
  const profiles = await q.select().from(s.chatProfile).where(inArray(s.chatProfile.userId, d.people.map(p => p.id)));
  return d.people.filter(p => d.pair(uid, p.id)).map(p => ({ id: p.id, name: p.name, image: p.image ? `/api/messenger/workspaces/${wid}/people/${encodeURIComponent(p.id)}/avatar?v=${p.updatedAt.getTime()}` : null, kind: d.kind(p), active: true, status: statusOf(p.id, profiles.find(r => r.userId === p.id)?.status) }));
}
export async function messages(q: Q, wid: string, cid: string, before?: number, search?: string): Promise<{ items: MessengerMessageDto[]; before: number | null }> {
  const m = s.messengerMessage;
  const rows = await q.select().from(m).where(and(messageWhere(wid, cid), before ? lt(m.seq, before) : undefined,
    search ? and(isNull(m.deletedAt), sql`position(lower(${search}) in lower(${m.body})) > 0`) : undefined)).orderBy(desc(m.seq)).limit(51);
  const more = rows.length > 50; rows.splice(50);
  const ids = rows.map(r => r.id);
  const attachments = ids.length ? await q.select().from(s.messengerAttachment).where(and(eq(s.messengerAttachment.workspaceId, wid), eq(s.messengerAttachment.conversationId, cid), inArray(s.messengerAttachment.messageId, ids))) : [];
  const reactions = ids.length ? await q.select().from(s.messengerReaction).where(inArray(s.messengerReaction.messageId, ids)) : [];
  const replyIds = rows.map(r => r.replyToId).filter((id): id is string => !!id);
  const replies = replyIds.length ? await q.select().from(m).where(and(messageWhere(wid, cid), inArray(m.id, replyIds))) : [];
  return { before: more ? rows.at(-1)!.seq : null, items: rows.reverse().map(r => {
    const reply = replies.find(x => x.id === r.replyToId && !x.deletedAt);
    const byEmoji = new Map<string, string[]>();
    for (const react of reactions.filter(x => x.messageId === r.id)) byEmoji.set(react.emoji, [...byEmoji.get(react.emoji) ?? [], react.userId]);
    return { id: r.id, conversationId: cid, seq: r.seq, authorId: r.authorId, body: r.deletedAt ? '' : r.body, replyTo: reply ? { id: reply.id, authorId: reply.authorId, body: reply.body.slice(0, 280) } : null,
      files: r.deletedAt ? [] : attachments.filter(a => a.messageId === r.id).map(a => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, createdAt: a.createdAt.toISOString() })),
      reactions: r.deletedAt ? [] : [...byEmoji].map(([emoji, userIds]) => ({ emoji, userIds })), createdAt: r.createdAt.toISOString(), editedAt: r.editedAt?.toISOString() ?? null, deleted: !!r.deletedAt, version: r.version,
      ...(!r.deletedAt && r.agentName ? { agentName: r.agentName } : {}),
      ...(!r.deletedAt && r.agentState ? { agentState: (r.agentState === 'queued' || r.agentState === 'running') &&
        r.agentDeadline && r.agentDeadline.getTime() <= Date.now() ? 'failed' as const : r.agentState } : {}),
      ...(r.bot ? { bot: r.bot, sources: r.deletedAt ? [] : r.sources ?? [], askedBy: r.askedBy } : {}) };
  }) };
}
export async function inbox(actor: SessionUser): Promise<MessengerInboxDto> {
  const workspaces = await db.select({ id: s.workspace.id, name: s.workspace.name }).from(s.workspace)
    .where(activeChatUser(sql`${s.workspace.id}`, actor.id));
  const [profile] = await db.select().from(s.chatProfile).where(eq(s.chatProfile.userId, actor.id));
  const conversations: ConversationDto[] = [], projects: MessengerInboxDto['projects'] = [];
  const mine = profile?.receipts ?? true;
  for (const ws of workspaces) {
    const rows = await db.select({ c: s.conversation, own: s.conversationMember }).from(s.conversation)
      .innerJoin(s.conversationMember, and(eq(s.conversationMember.conversationId, s.conversation.id), eq(s.conversationMember.workspaceId, ws.id), eq(s.conversationMember.userId, actor.id)))
      .where(and(eq(s.conversation.workspaceId, ws.id), visibleConversation(sql`${s.conversation.workspaceId}`, sql`${s.conversation.id}`, actor.id))).orderBy(desc(s.conversation.updatedAt));
    if (rows.length) {
      const d = await directory(db, ws.id), profiles = await db.select().from(s.chatProfile).where(inArray(s.chatProfile.userId, d.people.map(p => p.id)));
      const cids = rows.map(r => r.c.id);
      const allMembers = await db.select({ cid: s.conversationMember.conversationId, id: s.user.id, name: s.user.name, readSeq: s.conversationMember.readSeq }).from(s.conversationMember).innerJoin(s.user, eq(s.user.id, s.conversationMember.userId)).where(and(eq(s.conversationMember.workspaceId, ws.id), inArray(s.conversationMember.conversationId, cids)));
      const lasts = await db.selectDistinctOn([s.messengerMessage.conversationId]).from(s.messengerMessage).where(and(eq(s.messengerMessage.workspaceId, ws.id), inArray(s.messengerMessage.conversationId, cids), isNull(s.messengerMessage.deletedAt))).orderBy(s.messengerMessage.conversationId, desc(s.messengerMessage.seq));
      const counts = await db.select({ cid: s.messengerMessage.conversationId, n: sql<number>`count(*)::int` }).from(s.messengerMessage).innerJoin(s.conversationMember, and(eq(s.conversationMember.workspaceId, ws.id), eq(s.conversationMember.conversationId, s.messengerMessage.conversationId), eq(s.conversationMember.userId, actor.id))).where(and(eq(s.messengerMessage.workspaceId, ws.id), inArray(s.messengerMessage.conversationId, cids), gt(s.messengerMessage.seq, s.conversationMember.readSeq), or(isNull(s.messengerMessage.authorId), ne(s.messengerMessage.authorId, actor.id)), isNull(s.messengerMessage.deletedAt))).groupBy(s.messengerMessage.conversationId);
      for (const { c, own } of rows) {
        const people = allMembers.filter(p => p.cid === c.id), ids = people.map(p => p.id);
        const participants: ChatContactDto[] = people.map(p => { const active = d.people.find(x => x.id === p.id); return {
          id: p.id, name: p.name, image: active?.image ? `/api/messenger/${c.id}/people/${encodeURIComponent(p.id)}/avatar?v=${active.updatedAt.getTime()}` : null,
          kind: active ? d.kind(active) : 'member', active: !!active, status: active ? statusOf(p.id, profiles.find(x => x.userId === p.id)?.status) : 'offline',
        }; });
        const last = lasts.find(m => m.conversationId === c.id), unread = counts.find(m => m.cid === c.id);
        // ADR 0364: Read status mutually – only those who share see it, and only those who share it
        const reads = mine ? people.filter(p => p.id !== actor.id && (profiles.find(x => x.userId === p.id)?.receipts ?? true)).map(p => ({ userId: p.id, seq: p.readSeq })) : undefined;
        conversations.push({ id: c.id, workspaceId: ws.id, workspaceName: ws.name, kind: c.kind, name: c.kind === 'direct' ? participants.filter(p => p.id !== actor.id).map(p => p.name).join(', ') : c.name ?? '', participants, ownerId: c.ownerId,
          unread: unread?.n ?? 0, lastSeq: c.lastSeq, lastMessage: last ? { body: last.body.slice(0, 180), authorId: last.authorId, at: last.createdAt.toISOString(), ...(last.bot ? { bot: true, agentName: last.agentName ?? undefined } : {}) } : null,
          pinned: own.pinned, muted: own.muted, archived: own.archived, canSend: ids.some(id => d.pair(actor.id, id)) && ids.every(id => id === actor.id || !d.people.some(p => p.id === id) || d.pair(actor.id, id)), version: c.version, ...(reads ? { reads } : {}) });
      }
    }
    const ps = await db.select({ p: s.project }).from(s.project).innerJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, actor.id))).where(and(eq(s.project.workspaceId, ws.id), isNull(s.project.archivedAt), isNull(s.project.trashedAt)));
    for (const { p } of ps) {
      const access = await projectAccess(actor.id, p.id); if (!access?.general || !seesTool(access, 'talk')) continue;
      const [setting] = await db.select().from(s.talkSetting).where(and(eq(s.talkSetting.projectId, p.id), eq(s.talkSetting.userId, actor.id)));
      const [r] = await db.select({ at: sql<Date | null>`max(${s.talkMessage.createdAt})`, n: sql<number>`count(*) filter (where ${s.talkMessage.authorId} <> ${actor.id} and ${s.talkMessage.createdAt} > ${(setting?.chatReadAt ?? new Date(0)).toISOString()})::int` }).from(s.talkMessage).where(and(eq(s.talkMessage.workspaceId, ws.id), eq(s.talkMessage.projectId, p.id), isNull(s.talkMessage.deletedAt)));
      projects.push({ id: p.id, workspaceId: ws.id, name: p.name, color: p.color, unread: r?.n ?? 0, lastAt: r?.at ? new Date(r.at).toISOString() : null });
    }
  }
  conversations.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.lastMessage?.at ?? '').localeCompare(a.lastMessage?.at ?? ''));
  return { workspaces, conversations, projects, status: { status: profile?.status ?? 'available', version: profile?.version ?? 0, receipts: mine } };
}
