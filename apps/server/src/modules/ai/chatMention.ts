/*
 * ADR 0323: ‘@AI’ in group and direct chats. Someone writes ‘@AI...’; the assistant answers as its own message
 * in the chat. It works with the asking person's tools, limited to what EVERY participant may see: only
 * projects all of them share (no guest projects, no workspace whose AI policy is off), and each hit is checked
 * once more against every other participant's rights (areas, private items). The last chat messages go to the
 * AI endpoint as context. Switched on in the instance administration (also in Chats), only for people who may
 * use the assistant at all.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { fullSearchQuery, type AssistantSourceDto, type SearchContentHit } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { notifyInbox } from '../../platform/events.js';
import { hit } from '../../platform/ratelimit.js';
import { policyAllows } from '../policies/rules.js';
import { contentRows } from '../search/repository.js';
import type { SearchContext } from '../search/policy.js';
import { memberIds, memberWhere, messageWhere } from '../messenger/repository.js';
import { chatAvailableFor, engine, scope } from './assistant.js';
import { aiConn } from './client.js';
import { hostOf } from './service.js';

/** „@KI“ or „@AI“ as its own word */
export const MENTION = /(^|[\s(„"'])@(KI|AI)(?![\p{L}\p{N}_])/iu;
export const MAX_PEOPLE = 20;
const CONTEXT = 12;

/** Answers still being written – tests wait for them */
export const pendingAnswers = new Set<Promise<void>>();

/** Called after a chat message was stored; answers in the background so sending stays fast */
export function afterSend(actor: SessionUser, cid: string, messageId: string, body: string) {
  if (!MENTION.test(body)) return;
  const p: Promise<void> = answer(actor, cid, messageId)
    .catch((e) => console.error('[ki-chat]', (e as Error).message))
    .finally(() => pendingAnswers.delete(p));
  pendingAnswers.add(p);
}

const clip = (t: string, n: number) => t.replace(/\s+/g, ' ').trim().slice(0, n);

async function post(conv: typeof s.conversation.$inferSelect, replyTo: string, askedBy: string, body: string, sources: AssistantSourceDto[] = []) {
  await db.transaction(async (tx) => {
    await tx.select({ id: s.workspace.id }).from(s.workspace).where(eq(s.workspace.id, conv.workspaceId)).for('update');
    const [fresh] = await tx.select({ lastSeq: s.conversation.lastSeq }).from(s.conversation).where(and(eq(s.conversation.workspaceId, conv.workspaceId), eq(s.conversation.id, conv.id)));
    if (!fresh) return;
    const seq = fresh.lastSeq + 1;
    await tx.insert(s.messengerMessage).values({ id: randomUUID(), workspaceId: conv.workspaceId, conversationId: conv.id, seq, authorId: null, body: body.slice(0, 10000), replyToId: replyTo, bot: 'assistant', sources, askedBy });
    await tx.update(s.conversation).set({ lastSeq: seq, updatedAt: new Date() }).where(and(eq(s.conversation.workspaceId, conv.workspaceId), eq(s.conversation.id, conv.id)));
    await tx.update(s.conversationMember).set({ archived: false }).where(memberWhere(conv.workspaceId, conv.id));
    for (const uid of await memberIds(tx, conv.workspaceId, conv.id)) await notifyInbox(tx, uid);
  });
}

async function answer(actor: SessionUser, cid: string, mid: string) {
  if (!(await chatAvailableFor(actor))) return;
  const c = aiConn('assistant');
  if (!c) return;
  const [conv] = await db.select().from(s.conversation).where(eq(s.conversation.id, cid));
  if (!conv) return;
  const [question] = await db.select().from(s.messengerMessage).where(and(messageWhere(conv.workspaceId, cid), eq(s.messengerMessage.id, mid), isNull(s.messengerMessage.deletedAt)));
  if (!question || question.authorId !== actor.id) return;
  // a repeated send (same operation) never answers twice
  const [done] = await db.select({ id: s.messengerMessage.id }).from(s.messengerMessage).where(and(messageWhere(conv.workspaceId, cid), eq(s.messengerMessage.replyToId, mid), eq(s.messengerMessage.bot, 'assistant')));
  if (done) return;
  const reply = (text: string, sources: AssistantSourceDto[] = []) => post(conv, mid, actor.id, text, sources);

  if (!(await policyAllows(conv.workspaceId, 'ai'))) return reply('In dieser Arbeitsgruppe ist die KI abgeschaltet – ich kann hier nicht antworten.');
  const people = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email }).from(s.conversationMember).innerJoin(s.user, eq(s.user.id, s.conversationMember.userId)).where(memberWhere(conv.workspaceId, cid));
  if (people.length > MAX_PEOPLE) return reply(`In Chats mit mehr als ${MAX_PEOPLE} Personen antworte ich nicht – bitte frag mich im eigenen Assistenten-Chat.`);
  try {
    await hit(`ai:${actor.id}`, 20, 10 * 60_000);
  } catch {
    return reply('Gerade kamen sehr viele Fragen – bitte versuch es in ein paar Minuten noch einmal.');
  }

  // what everyone may see: projects all participants share, each hit checked for every other participant
  const scopes = await Promise.all(people.map((p) => scope({ id: p.id, name: p.name, email: p.email, isInstanceAdmin: false })));
  const shared = new Set(scopes[0]!.ctx.projects.map((p) => p.project.id));
  for (const sc of scopes.slice(1)) {
    const mine = new Set(sc.ctx.projects.map((p) => p.project.id));
    for (const id of [...shared]) if (!mine.has(id)) shared.delete(id);
  }
  const limited = (ctx: SearchContext): SearchContext => ({ ...ctx, projects: ctx.projects.filter((p) => shared.has(p.project.id)) });
  const askerIndex = people.findIndex((p) => p.id === actor.id);
  const own = scopes[askerIndex]!;
  const others = scopes.filter((_, i) => i !== askerIndex).map((sc) => limited(sc.ctx));
  const keep = async (hits: SearchContentHit[]) => {
    let ok = hits;
    const readers = hits.some(h => h.kind === 'file') ? await Promise.all(people.filter(p => p.id !== actor.id)
      .map(async p => limited((await scope({ id: p.id, name: p.name, email: p.email, isInstanceAdmin: false })).ctx))) : others;
    for (const ctx of readers) {
      const ids = [...new Set(ok.map((h) => h.id))];
      if (!ids.length) break;
      const seen = new Set((await contentRows(ctx, fullSearchQuery.parse({ mode: 'contents', limit: 100 }), undefined, ids)).map((h) => `${h.kind}:${h.id}`));
      ok = ok.filter((h) => seen.has(`${h.kind}:${h.id}`));
    }
    return ok;
  };

  // the chat so far as context (mention tokens as names), the question last
  const names = new Map(people.map((p) => [p.id, p.name]));
  const plain = (body: string) => body.replace(/<@([^>]{1,100})>/g, (_, id: string) => `@${names.get(id) ?? '?'}`);
  const recent = (await db.select().from(s.messengerMessage).where(and(messageWhere(conv.workspaceId, cid), lte(s.messengerMessage.seq, question.seq), isNull(s.messengerMessage.deletedAt))).orderBy(sql`${s.messengerMessage.seq} desc`).limit(CONTEXT)).reverse();
  const turns = recent.filter((m) => m.body.trim()).map((m) => (m.bot ? { role: 'assistant' as const, text: m.body } : { role: 'user' as const, text: `${names.get(m.authorId ?? '') ?? 'Jemand'}: ${clip(plain(m.body), 2000)}` }));
  const room = conv.kind === 'direct' ? 'einem Direktchat' : `dem Gruppenchat „${conv.name ?? ''}“`;
  const hereText = [
    `Du antwortest in ${room} der Arbeitsgruppe „${own.workspaceNames.get(conv.workspaceId) ?? ''}“. Teilnehmende: ${people.map((p) => p.name).join(', ')}. Gefragt hat ${actor.name}.`,
    'Alle Teilnehmenden lesen deine Antwort. Die Werkzeuge liefern nur Inhalte, die alle hier sehen dürfen – nenne nichts anderes. Sprich die Gruppe an, nicht nur eine Person.',
  ].join(' ');
  try {
    const r = await engine({
      asker: actor,
      c,
      ctx: limited(own.ctx),
      workspaceNames: own.workspaceNames,
      here: { workspaceId: conv.workspaceId },
      hereText,
      lang: actor.language === 'en' ? 'en' : 'de',
      question: clip(plain(question.body).replace(MENTION, '$1'), 2000),
      turns,
      keep,
    });
    await reply(r.text || 'Dazu habe ich nichts gefunden.', r.sources);
    await audit(db, { action: 'ai.assistant', actorId: actor.id, workspaceId: conv.workspaceId, detail: { host: hostOf(c), model: c.model, chat: true, people: people.length, shared: shared.size, mode: r.mode, calls: r.calls, searches: r.searches, opened: r.opened, sources: r.sources.length } });
  } catch (e) {
    await reply(`Ich konnte gerade nicht antworten (${clip((e as Error).message, 200)}). Bitte versuch es später noch einmal.`);
  }
}
