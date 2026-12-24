import { and, eq, sql, type SQL } from 'drizzle-orm';
import { isLinkGuestEmail, todayIn } from '@werft/domain';
import type { ChatAccessDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { forbidden, notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { requireWorkspace } from '../workspaces/policy.js';

export type Q = Tx | typeof db;
export const uuid = (id: string) => /^[0-9a-f-]{36}$/.test(id);

/** Gäste benötigen weiterhin einen gültigen Projektzugang. Auch Linkpause, Ablauf und Notfallsperre wirken sofort. */
export function activeChatUser(workspaceId: SQL | string, userId: SQL | string): SQL {
  const today = todayIn(config.timeZone);
  return sql`exists (select 1 from workspace_member cw join workspace ws on ws.id = cw.workspace_id
    where cw.workspace_id = ${workspaceId} and cw.user_id = ${userId} and not cw.suspended and ws.archived_at is null
    and (cw.role <> 'guest' or exists (
      select 1 from project_member pm join project p on p.id = pm.project_id
      where pm.user_id = cw.user_id and p.workspace_id = cw.workspace_id and pm.role = 'guest'
      and p.trashed_at is null and p.archived_at is null and (pm.guest_until is null or pm.guest_until >= ${today})
      and coalesce(p.settings->'externalLock', 'null'::jsonb) = 'null'::jsonb
      and not exists (select 1 from link_guest lg join project_link pl on pl.id = lg.link_id
        where lg.user_id = pm.user_id and (pl.revoked_at is not null or (pl.expires_on is not null and pl.expires_on < ${today}) or p.settings->>'sharing' = 'off'))
    )))`;
}

export async function requireChatWorkspace(actor: SessionUser, wid: string, q: Q = db) {
  if (!uuid(wid)) throw notFound();
  const [row] = await q.select({ id: schema.workspace.id, name: schema.workspace.name, role: schema.workspaceMember.role })
    .from(schema.workspace).innerJoin(schema.workspaceMember, and(eq(schema.workspaceMember.workspaceId, schema.workspace.id), eq(schema.workspaceMember.userId, actor.id)))
    .where(and(eq(schema.workspace.id, wid), activeChatUser(wid, actor.id)));
  if (!row) throw notFound();
  return row;
}

export async function requireChatAdmin(actor: SessionUser, wid: string, q: Q = db) {
  if (!uuid(wid)) throw notFound();
  if (!actor.isInstanceAdmin) await requireWorkspace(actor, wid, 'admin', q);
  const [ws] = await q.select({ id: schema.workspace.id }).from(schema.workspace).where(eq(schema.workspace.id, wid));
  if (!ws) throw notFound();
}

export async function accessRule(q: Q, wid: string, uid: string): Promise<ChatAccessDto> {
  const [row] = await q.select().from(schema.chatAccess).where(and(eq(schema.chatAccess.workspaceId, wid), eq(schema.chatAccess.userId, uid)));
  return row ?? { workspaceId: wid, userId: uid, mode: 'default', userIds: [], teamIds: [], version: 0 };
}

export async function directory(q: Q, wid: string) {
  const people = await q.select({ id: schema.user.id, name: schema.user.name, image: sql<string | null>`case when ${schema.user.image} is not null then 'present' else null end`, updatedAt: schema.user.updatedAt, email: schema.user.email, role: schema.workspaceMember.role })
    .from(schema.workspaceMember).innerJoin(schema.user, eq(schema.user.id, schema.workspaceMember.userId))
    .where(and(eq(schema.workspaceMember.workspaceId, wid), activeChatUser(wid, sql`${schema.user.id}`)));
  const rules = await q.select().from(schema.chatAccess).where(eq(schema.chatAccess.workspaceId, wid));
  const teams = await q.select().from(schema.team).where(and(eq(schema.team.workspaceId, wid), eq(schema.team.archived, false)));
  const byId = new Map(people.map(p => [p.id, p]));
  const ruleById = new Map(rules.map(r => [r.userId, r]));
  const allow = (from: string, to: string) => {
    const person = byId.get(from);
    if (!person || !byId.has(to)) return false;
    const rule = ruleById.get(from);
    const mode = rule?.mode ?? 'default';
    if (mode === 'none') return false;
    if (mode === 'workspace' || mode === 'default' && person.role !== 'guest') return true;
    return mode === 'selected' && (!!rule?.userIds.includes(to) || teams.some(t => rule?.teamIds.includes(t.id) && t.memberIds.includes(to)));
  };
  // Eine Freigabe darf die persönliche Einschränkung der Gegenseite nicht umgehen.
  const pair = (a: string, b: string) => a !== b && allow(a, b) && allow(b, a);
  return { people, teams, rules, pair, kind: (p: typeof people[number]) => isLinkGuestEmail(p.email) ? 'link_guest' as const : p.role === 'guest' ? 'guest' as const : 'member' as const };
}

export async function conversationAccess(actor: SessionUser, id: string, q: Q = db, write = false) {
  if (!uuid(id)) throw notFound();
  const [row] = await q.select({ c: schema.conversation, member: schema.conversationMember })
    .from(schema.conversation).innerJoin(schema.conversationMember, and(eq(schema.conversationMember.conversationId, schema.conversation.id), eq(schema.conversationMember.workspaceId, schema.conversation.workspaceId), eq(schema.conversationMember.userId, actor.id)))
    .where(and(eq(schema.conversation.id, id), activeChatUser(sql`${schema.conversation.workspaceId}`, actor.id)));
  if (!row) throw notFound();
  const own = await accessRule(q, row.c.workspaceId, actor.id);
  if (own.mode === 'none') throw notFound();
  if (write) {
    const d = await directory(q, row.c.workspaceId);
    const members = await q.select({ userId: schema.conversationMember.userId }).from(schema.conversationMember).where(and(eq(schema.conversationMember.workspaceId, row.c.workspaceId), eq(schema.conversationMember.conversationId, id)));
    if (!members.some(m => d.pair(actor.id, m.userId)) || members.some(m => m.userId !== actor.id && d.people.some(p => p.id === m.userId) && !d.pair(actor.id, m.userId))) {
      throw forbidden('Für dieses Gespräch sind die Chatkontakte nicht mehr freigegeben. Der bisherige Verlauf bleibt lesbar.');
    }
  }
  return row;
}

/** Für Glocke, E-Mail und Push: aktuell erlaubter Teilnehmer, keine Administrations-Sonderrechte. */
export function visibleConversation(workspaceId: SQL, conversationId: SQL, userId: string): SQL {
  return sql`(${activeChatUser(workspaceId, userId)} and exists (select 1 from conversation_member cm
    where cm.workspace_id = ${workspaceId} and cm.conversation_id = ${conversationId} and cm.user_id = ${userId})
    and not exists (select 1 from chat_access ca where ca.workspace_id = ${workspaceId} and ca.user_id = ${userId} and ca.mode = 'none'))`;
}
