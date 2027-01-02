/*
 * ADR 0327: ‘@AI’ in the project chat and in topic replies. Same rules as in task comments (ADR 0324): the
 * assistant answers as its own message without author; it searches only in this project and names only what
 * every reader may see. Readers of the chat are all members who see ‘General’ (guests included); readers of a
 * topic are all members whose own search finds the topic. Context: the last chat messages, or the topic with
 * its latest replies. Separate switch ‘Also in the project chat and in topics with @AI’ in the administration;
 * only people who may use the assistant can ask.
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import { fullSearchQuery, type AiActionDto, type AssistantSourceDto, type SearchContentHit } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { hit } from '../../platform/ratelimit.js';
import { accessFor } from '../access/service.js';
import { policyAllows } from '../policies/rules.js';
import { contentRows } from '../search/repository.js';
import { searchContext, type SearchContext } from '../search/policy.js';
import { insertBotAnswer } from '../talk/service.js';
import { engine, scope, talkAvailableFor } from './assistant.js';
import { aiConn } from './client.js';
import { MAX_READERS, mentionsKi, PROPOSE_HINT, proposer } from './commentMention.js';
import { hostOf } from './service.js';

const CHAT_CONTEXT = 12;
const TOPIC_CONTEXT = 15;

export const pendingTalkAnswers = new Set<Promise<void>>();

export function afterTalk(actor: SessionUser, kind: 'message' | 'post', projectId: string, id: string, body: string) {
  if (!mentionsKi(body)) return;
  const p: Promise<void> = answer(actor, kind, projectId, id)
    .catch((e) => console.error('[ki-projektchat]', (e as Error).message))
    .finally(() => pendingTalkAnswers.delete(p));
  pendingTalkAnswers.add(p);
}

const clip = (t: string | null | undefined, n: number) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

async function answer(actor: SessionUser, kind: 'message' | 'post', projectId: string, questionId: string) {
  if (!(await talkAvailableFor(actor))) return;
  const c = aiConn('assistant');
  if (!c) return;
  const table = kind === 'message' ? s.talkMessage : s.talkPost;
  const [q] = await db.select().from(table).where(and(eq(table.projectId, projectId), eq(table.id, questionId), isNull(table.deletedAt)));
  if (!q || q.authorId !== actor.id || q.bot) return;
  const [done] = await db.select({ id: table.id }).from(table).where(and(eq(table.projectId, projectId), eq(table.questionId, questionId)));
  if (done) return;
  const topicId = kind === 'post' ? (q as typeof s.talkPost.$inferSelect).topicId : null;
  const [project] = await db.select({ name: s.project.name }).from(s.project).where(eq(s.project.id, projectId));
  const reply = (body: string, sources: AssistantSourceDto[] = [], actions: AiActionDto[] = []) => insertBotAnswer({ kind, workspaceId: q.workspaceId, projectId, topicId, askedBy: actor.id, questionId, body, sources, actions });

  if (!(await policyAllows(q.workspaceId, 'ai'))) return reply('In dieser Arbeitsgruppe ist die KI abgeschaltet – ich kann hier nicht antworten.');
  const own = await scope(actor);
  if (!own.ctx.projects.some((p) => p.project.id === projectId)) return;
  try {
    await hit(`ai:${actor.id}`, 20, 10 * 60_000);
  } catch {
    return reply('Gerade kamen sehr viele Fragen – bitte versuch es in ein paar Minuten noch einmal.');
  }

  // readers: chat = everyone who sees „Allgemein“; topic = everyone whose search finds it (guests included)
  const members = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email, role: s.projectMember.role }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, projectId));
  const allQ = fullSearchQuery.parse({ mode: 'contents', limit: 100 });
  const readers: SearchContext[] = [];
  for (const m of members) {
    if (m.id === actor.id) continue;
    if (kind === 'message') {
      const access = await accessFor(db, projectId, m.id, m.role);
      if (!access.full && !access.general) continue;
    }
    let ctx: SearchContext;
    try {
      ctx = await searchContext({ id: m.id, name: m.name, email: m.email, isInstanceAdmin: false }, fullSearchQuery.parse({ project: projectId }));
    } catch {
      continue;
    }
    if (topicId && !(await contentRows(ctx, allQ, undefined, [topicId])).some((h) => h.kind === 'topic' && h.id === topicId)) continue;
    readers.push(ctx);
  }
  async function currentReaders() {
    return Promise.all(readers.map(ctx => {
      const m = members.find(person => person.id === ctx.actorId)!;
      return searchContext({ id: m.id, name: m.name, email: m.email, isInstanceAdmin: false }, fullSearchQuery.parse({ project: projectId }));
    }));
  }
  const tooMany = readers.length > MAX_READERS;
  const keep = async (hits: SearchContentHit[]) => {
    if (tooMany) return [];
    const ids = [...new Set(hits.map((h) => h.id))];
    if (!ids.length || !readers.length) return hits;
    const audience = hits.some(h => h.kind === 'file') ? await currentReaders() : readers;
    const sets = await Promise.all(audience.map(async (ctx) => new Set<string>((await contentRows(ctx, allQ, undefined, ids)).map((h) => `${h.kind}:${h.id}`))));
    return hits.filter((h) => sets.every((x) => x.has(`${h.kind}:${h.id}`)));
  };

  const names = new Map(members.map((m) => [m.id, m.name]));
  const plain = (body: string) => body.replace(/<@([^>]{1,100})>/g, (_, id: string) => (id === 'ki' ? '@KI' : `@${names.get(id) ?? '?'}`));
  const who = (m: { bot: string | null; authorId: string | null }) => (m.bot ? 'KI-Assistent' : (names.get(m.authorId ?? '') ?? 'Jemand'));
  let context: string;
  if (kind === 'message') {
    const rows = await db.select().from(s.talkMessage).where(and(eq(s.talkMessage.projectId, projectId), isNull(s.talkMessage.deletedAt))).orderBy(desc(s.talkMessage.createdAt)).limit(CHAT_CONTEXT + 1);
    const history = rows.reverse().filter((m) => m.id !== questionId).map((m) => `${who(m)} (${m.createdAt.toISOString().slice(0, 16).replace('T', ' ')}): ${clip(plain(m.body), 600)}`);
    context = [`Du antwortest im Projektchat des Projekts „${project?.name ?? ''}“. Gefragt hat ${actor.name}. Alle im Projektchat lesen deine Antwort.`, history.length ? `\nLetzte Nachrichten (alt → neu):\n${history.join('\n')}` : ''].join('\n');
  } else {
    const [topic] = await db.select().from(s.talkTopic).where(eq(s.talkTopic.id, topicId!));
    const rows = await db.select().from(s.talkPost).where(and(eq(s.talkPost.topicId, topicId!), isNull(s.talkPost.deletedAt))).orderBy(desc(s.talkPost.createdAt)).limit(TOPIC_CONTEXT + 1);
    const history = rows.reverse().filter((m) => m.id !== questionId).map((m) => `${who(m)} (${m.createdAt.toISOString().slice(0, 10)}): ${clip(plain(m.body), 800)}`);
    context = [
      `Du antwortest in einem Thema des Projekts „${project?.name ?? ''}“. Gefragt hat ${actor.name}. Alle, die dieses Thema sehen, lesen deine Antwort.`,
      `\nDas Thema: „${clip(topic?.title, 300)}“${topic?.resolvedAt ? ' (erledigt)' : ''}${topic?.decisionNeeded ? ' – hier ist eine Entscheidung nötig' : ''}\nVon ${names.get(topic?.authorId ?? '') ?? 'Jemand'}: ${clip(plain(topic?.body ?? ''), 3000)}`,
      history.length ? `\nBisherige Antworten (alt → neu):\n${history.join('\n')}` : '',
    ].join('\n');
  }
  const hereText = [
    context,
    tooMany ? '\nDas Projekt hat sehr viele Beteiligte: Antworte nur aus dem Gesprächsverlauf, die Werkzeuge liefern nichts.' : '\nDie Werkzeuge suchen nur in diesem Projekt und liefern nur, was alle Lesenden sehen dürfen – nenne nichts anderes.',
    'Antworte kurz und sachlich wie eine kundige Kollegin. Fasse auf Wunsch den Verlauf zusammen; nutze die Werkzeuge, wenn die Frage über das Gespräch hinausgeht.',
  ].join('\n');
  const ctx: SearchContext = { ...own.ctx, projects: own.ctx.projects.filter((p) => p.project.id === projectId) };
  const question = clip(plain(q.body).replace(/@KI\b[:,]?/i, ''), 2000) || 'Bitte hilf hier weiter.';
  try {
    // ADR 0328: suggestions with a button – in a topic linked to it, in the chat unlinked
    const proposals = await proposer(projectId, kind === 'post' ? { kind: 'topic', id: topicId } : { kind: 'chat', id: null });
    const r = await engine({ asker: actor, c, ctx, workspaceNames: own.workspaceNames, here: { projectId }, hereText: `${hereText}\n\n${PROPOSE_HINT}`, lang: actor.language === 'en' ? 'en' : 'de', question, turns: [{ role: 'user', text: question }], keep, extraTools: [proposals.tool] });
    await reply(r.text || (proposals.actions.length ? 'Hier sind meine Vorschläge:' : 'Dazu habe ich nichts gefunden.'), r.sources, proposals.actions);
    await audit(db, { action: 'ai.assistant', actorId: actor.id, workspaceId: q.workspaceId, projectId, detail: { host: hostOf(c), model: c.model, talk: kind, readers: readers.length + 1, actions: proposals.actions.length, mode: r.mode, calls: r.calls, searches: r.searches, opened: r.opened, sources: r.sources.length } });
  } catch (e) {
    await reply(`Ich konnte gerade nicht antworten (${clip((e as Error).message, 200)}). Bitte versuch es später noch einmal.`);
  }
}
