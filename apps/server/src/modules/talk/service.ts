import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { AiActionDto, AssistantSourceDto, ChatMessageDto, ChatPageDto, DecisionDto, DecisionRefDto, PostDto, ReactionDto, TalkLevel, TalkStateDto, TaskDto, TaskLinkDto, TopicDetailDto, TopicDto, TopicListItemDto, TopicResultDto } from '@werft/contracts';
import { attachmentsFor, content, type TalkContent } from './attachments.js';
import { descriptionText, type DescriptionNode } from '@werft/domain';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyInbox } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { assertArea } from '../areas/service.js';
import { areaCondition, areaOf, ctxSees, emitAccessChanged, retagEvents, stageOf, type Access } from '../access/service.js';
import { addLinkTx } from '../links/service.js';
import { scopeCondition, type AreaScope } from '../areas/service.js';
import { excerptOf, validMentions } from '../comments/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';

/**
 * Gespräche (Paket P13). Diskussionen (Thema + Antworten) und Projektchat; autorengebunden (ADR 0015): bearbeiten
 * und löschen nur die Autorin oder die Projektleitung, „erledigt“ dürfen alle im Projekt setzen.
 *
 * Benachrichtigungen je Person und Projekt (`talk_setting.level`):
 * - `all` (Standard): neue Themen und Antworten; im Chat nur Erwähnungen (sonst zählt der Reiter Ungelesenes)
 * - `mentions`: nur Erwähnungen
 * - `mute`: nichts
 */

const { talkTopic, talkPost, talkMessage, talkReaction, talkSetting, talkTopicRead, talkDecision, talkResult, projectMember } = schema;
type Q = Tx | typeof db;
type Ctx = ProjectCtx & { role?: string };
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
export type TalkKind = 'topic' | 'post' | 'message';

/* ---------- Umwandlung ---------- */

async function reactionsFor(q: Q, ids: string[]): Promise<Map<string, ReactionDto[]>> {
  const out = new Map<string, ReactionDto[]>();
  if (!ids.length) return out;
  const rows = await q.select().from(talkReaction).where(inArray(talkReaction.targetId, ids)).orderBy(asc(talkReaction.createdAt));
  for (const id of ids) {
    const byEmoji = new Map<string, string[]>();
    for (const r of rows) if (r.targetId === id) (byEmoji.get(r.emoji) ?? byEmoji.set(r.emoji, []).get(r.emoji)!).push(r.userId);
    out.set(
      id,
      [...byEmoji].map(([emoji, userIds]) => ({ emoji, userIds })),
    );
  }
  return out;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

type DecisionRow = typeof talkDecision.$inferSelect;
function decisionDto(r: DecisionRow, superseded: boolean, ref: DecisionRefDto | null): DecisionDto {
  return { id: r.id, topicId: r.topicId, text: r.text, decidedBy: r.decidedBy, decidedAt: r.createdAt.toISOString(), ref, taskId: r.taskId, superseded };
}

/** Jüngste Entscheidung je Thema (Bezug nur im Thema selbst – dort mit Sichtprüfung, nicht in Ereignissen) */
async function latestDecisions(q: Q, topicIds: string[]): Promise<Map<string, DecisionRow>> {
  const out = new Map<string, DecisionRow>();
  if (!topicIds.length) return out;
  const rows = await q.selectDistinctOn([talkDecision.topicId]).from(talkDecision).where(inArray(talkDecision.topicId, topicIds)).orderBy(talkDecision.topicId, desc(talkDecision.createdAt), desc(talkDecision.id));
  for (const r of rows) out.set(r.topicId, r);
  return out;
}

/** Briefing AF24: Ergebniszeilen als DTO – bearbeitete/gelöschte Antworten werden beim Lesen erkannt */
async function resultDtos(q: Q, rows: (typeof talkResult.$inferSelect)[]): Promise<TopicResultDto[]> {
  const postIds = [...new Set(rows.map((r) => r.postId).filter((x): x is string => !!x))];
  const posts = postIds.length ? await q.select({ id: talkPost.id, editedAt: talkPost.editedAt, deletedAt: talkPost.deletedAt }).from(talkPost).where(inArray(talkPost.id, postIds)) : [];
  const byId = new Map(posts.map((p) => [p.id, p]));
  return rows.map((r) => {
    const p = r.postId ? byId.get(r.postId) : undefined;
    return {
      text: r.text,
      postId: r.postId,
      setBy: r.setBy,
      setAt: r.setAt.toISOString(),
      cleared: r.cleared,
      postEdited: !!p?.editedAt && p.editedAt > r.setAt,
      postGone: !!r.postId && (!p || !!p.deletedAt),
    };
  });
}

async function latestResults(q: Q, topicIds: string[]): Promise<Map<string, TopicResultDto>> {
  const out = new Map<string, TopicResultDto>();
  if (!topicIds.length) return out;
  const rows = await q.selectDistinctOn([talkResult.topicId]).from(talkResult).where(inArray(talkResult.topicId, topicIds)).orderBy(talkResult.topicId, desc(talkResult.setAt), desc(talkResult.id));
  const dtos = await resultDtos(q, rows);
  rows.forEach((r, i) => {
    if (!r.cleared) out.set(r.topicId, dtos[i]!);
  });
  return out;
}

async function topicDtos(q: Q, rows: (typeof talkTopic.$inferSelect)[]): Promise<TopicDto[]> {
  const attachments = await attachmentsFor(q, rows[0]?.workspaceId ?? '', rows.map(r => r.id));
  const results = await latestResults(
    q,
    rows.map((r) => r.id),
  );
  const reactions = await reactionsFor(
    q,
    rows.map((r) => r.id),
  );
  const decisions = await latestDecisions(
    q,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    title: r.title,
    body: r.body,
    bodyDoc: 'bodyDoc' in r ? r.bodyDoc : undefined,
    attachments: attachments.get(r.id) ?? [],
    authorId: r.authorId,
    reactions: reactions.get(r.id) ?? [],
    replyCount: r.replyCount,
    lastActivityAt: r.lastActivityAt.toISOString(),
    lastAuthorId: r.lastAuthorId,
    resolvedAt: iso(r.resolvedAt),
    resolvedBy: r.resolvedBy,
    taskId: r.taskId,
    areaId: r.areaId,
    decisionNeeded: r.decisionNeeded,
    decision: decisions.has(r.id) ? decisionDto(decisions.get(r.id)!, false, null) : null,
    result: results.get(r.id) ?? null,
    createdAt: r.createdAt.toISOString(),
    editedAt: iso(r.editedAt),
    version: r.version,
  }));
}

async function postDtos(q: Q, rows: (typeof talkPost.$inferSelect)[]): Promise<PostDto[]> {
  const attachments = await attachmentsFor(q, rows[0]?.workspaceId ?? '', rows.map(r => r.id));
  const reactions = await reactionsFor(
    q,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    topicId: r.topicId,
    body: r.body,
    bodyDoc: 'bodyDoc' in r ? r.bodyDoc : undefined,
    attachments: attachments.get(r.id) ?? [],
    authorId: r.authorId,
    reactions: reactions.get(r.id) ?? [],
    taskId: r.taskId,
    createdAt: r.createdAt.toISOString(),
    editedAt: iso(r.editedAt),
    version: r.version,
    bot: r.bot ?? null,
    sources: r.sources ?? [],
    askedBy: r.askedBy ?? null,
    questionId: r.questionId ?? null,
    actions: r.actions ?? [],
  }));
}

async function messageDtos(q: Q, rows: (typeof talkMessage.$inferSelect)[]): Promise<ChatMessageDto[]> {
  const attachments = await attachmentsFor(q, rows[0]?.workspaceId ?? '', rows.map(r => r.id));
  const reactions = await reactionsFor(
    q,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    body: r.body,
    bodyDoc: undefined,
    attachments: attachments.get(r.id) ?? [],
    authorId: r.authorId,
    reactions: reactions.get(r.id) ?? [],
    taskId: r.taskId,
    createdAt: r.createdAt.toISOString(),
    editedAt: iso(r.editedAt),
    version: r.version,
    bot: r.bot ?? null,
    sources: r.sources ?? [],
    askedBy: r.askedBy ?? null,
    questionId: r.questionId ?? null,
    actions: r.actions ?? [],
  }));
}

const one = async <T>(p: Promise<T[]>) => (await p)[0]!;
async function topicDtoTx(q: Q, id: string) {
  return one(topicDtos(q, await q.select().from(talkTopic).where(eq(talkTopic.id, id))));
}
async function postDtoTx(q: Q, id: string) {
  return one(postDtos(q, await q.select().from(talkPost).where(eq(talkPost.id, id))));
}
async function messageDtoTx(q: Q, id: string) {
  return one(messageDtos(q, await q.select().from(talkMessage).where(eq(talkMessage.id, id))));
}

/* ---------- Benachrichtigungen ---------- */

/** Stufe je Projektmitglied (ohne Eintrag: „alles“) */
async function levels(q: Q, projectId: string): Promise<Map<string, TalkLevel>> {
  const rows = await q
    .select({ userId: projectMember.userId, level: talkSetting.level })
    .from(projectMember)
    .leftJoin(talkSetting, and(eq(talkSetting.projectId, projectMember.projectId), eq(talkSetting.userId, projectMember.userId)))
    .where(eq(projectMember.projectId, projectId));
  return new Map(rows.map((r) => [r.userId, (r.level ?? 'all') as TalkLevel]));
}

/** Erwähnte (wenn nicht stumm) bekommen „erwähnt“, alle mit „alles“ die allgemeine Nachricht – niemand doppelt */
async function notifyTalk(
  tx: Tx,
  ctx: ProjectCtx,
  n: { mentions: string[]; general: 'topic' | 'reply' | null; title: string; body: string; topicId?: string; messageId?: string; source?: string },
) {
  const lv = await levels(tx, ctx.projectId);
  const mentioned = n.mentions.filter((u) => (lv.get(u) ?? 'all') !== 'mute');
  const excerpt = await excerptOf(tx, ctx.projectId, n.body);
  // ADR 0217: voller Text und Dateinamen für die Benachrichtigungs-Mail
  const files = n.source ? ((await attachmentsFor(tx, ctx.workspaceId, [n.source])).get(n.source) ?? []).map((f) => ({ name: f.name, size: f.size })) : [];
  const detail = { text: (await excerptOfFull(tx, ctx.projectId, n.body)).trim(), files };
  const base = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, topicId: n.topicId ?? null, messageId: n.messageId ?? null, actorId: ctx.actor.id, title: n.title, excerpt, detail };
  await notify(tx, { ...base, kind: 'mention', userIds: mentioned });
  if (n.general) {
    const all = [...lv].filter(([u, l]) => l === 'all' && !mentioned.includes(u)).map(([u]) => u);
    await notify(tx, { ...base, kind: n.general, userIds: all });
  }
}

/* ---------- Lesen ---------- */

export async function topics(projectId: string, userId: string, state: 'open' | 'resolved', access?: Access): Promise<TopicListItemDto[]> {
  const rows = await db
    .select({ t: talkTopic, readAt: talkTopicRead.readAt })
    .from(talkTopic)
    .leftJoin(talkTopicRead, and(eq(talkTopicRead.topicId, talkTopic.id), eq(talkTopicRead.userId, userId)))
    .where(
      and(
        eq(talkTopic.projectId, projectId),
        isNull(talkTopic.deletedAt),
        state === 'open' ? isNull(talkTopic.resolvedAt) : isNotNull(talkTopic.resolvedAt),
        access ? areaCondition(access, talkTopic.areaId) : undefined,
      ),
    )
    .orderBy(desc(talkTopic.lastActivityAt), desc(talkTopic.id))
    .limit(state === 'open' ? 500 : 200);
  const dtos = await topicDtos(
    db,
    rows.map((r) => r.t),
  );
  // ADR 0250: für die Kartenansicht – Beteiligte, neue Antworten für mich, Vorschau der jüngsten Antwort
  const ids = rows.map((r) => r.t.id);
  const stats = new Map<string, { authors: string[]; fresh: number; last: string | null }>();
  if (ids.length) {
    const agg = await db
      .select({
        topicId: talkPost.topicId,
        authors: sql<string[] | null>`array_agg(${talkPost.authorId} order by ${talkPost.createdAt} desc) filter (where ${talkPost.authorId} is not null)`,
        fresh: sql<number>`count(*) filter (where ${talkPost.authorId} is distinct from ${userId} and (${talkTopicRead.readAt} is null or ${talkPost.createdAt} > ${talkTopicRead.readAt}))::int`,
        last: sql<string | null>`(array_agg(${talkPost.body} order by ${talkPost.createdAt} desc))[1]`,
      })
      .from(talkPost)
      .leftJoin(talkTopicRead, and(eq(talkTopicRead.topicId, talkPost.topicId), eq(talkTopicRead.userId, userId)))
      .where(and(inArray(talkPost.topicId, ids), isNull(talkPost.deletedAt)))
      .groupBy(talkPost.topicId);
    for (const a of agg) stats.set(a.topicId, { authors: a.authors ?? [], fresh: Number(a.fresh), last: a.last });
  }
  return Promise.all(
    dtos.map(async (d, i) => {
      const r = rows[i]!;
      const st = stats.get(d.id);
      const participants = [...new Set([...(st?.authors ?? []), ...(d.authorId ? [d.authorId] : [])])].slice(0, 8);
      return {
        ...d,
        unread: r.t.lastAuthorId !== userId && (!r.readAt || r.readAt < r.t.lastActivityAt),
        participants,
        newReplies: st?.fresh ?? 0,
        lastPreview: st?.last ? await excerptOf(db, projectId, st.last) : null,
      };
    }),
  );
}

/** Bezüge der Entscheidungen auflösen – Titel und Link nur, wenn es den Inhalt noch gibt und die Person ihn sieht */
async function decisionRefs(q: Q, projectId: string, rows: DecisionRow[], access?: Access): Promise<Map<string, DecisionRefDto>> {
  const out = new Map<string, DecisionRefDto>();
  for (const r of rows) {
    if (!r.refKind || !r.refId) continue;
    const at = await areaOf(q, r.refKind, r.refId);
    let available = !!at && at.projectId === projectId && (!access || ctxSees({ access }, at.areaId));
    let folderId: string | null = null;
    if (available && r.refKind === 'file') {
      const [f] = await q.select({ folderId: schema.file.folderId, deletedAt: schema.file.deletedAt }).from(schema.file).where(eq(schema.file.id, r.refId));
      available = !!f && !f.deletedAt;
      folderId = f?.folderId ?? null;
    }
    if (available && r.refKind === 'page') {
      const [p] = await q.select({ archivedAt: schema.docPage.archivedAt }).from(schema.docPage).where(eq(schema.docPage.id, r.refId));
      available = !!p && !p.archivedAt;
    }
    // Verborgenes bleibt verborgen – auch der damalige Titel
    if (!available && at && access && !ctxSees({ access }, at.areaId)) continue;
    out.set(r.id, { kind: r.refKind, id: r.refId, title: r.refTitle ?? '', versionId: r.refVersionId, versionNumber: r.refVersionNumber, available, folderId });
  }
  return out;
}

export async function topicDetail(projectId: string, id: string, userId: string, access?: Access): Promise<TopicDetailDto | null> {
  const [t] = await db.select().from(talkTopic).where(and(eq(talkTopic.projectId, projectId), eq(talkTopic.id, id), isNull(talkTopic.deletedAt)));
  if (!t) return null;
  const posts = await db
    .select()
    .from(talkPost)
    .where(and(eq(talkPost.topicId, id), isNull(talkPost.deletedAt)))
    .orderBy(asc(talkPost.createdAt), asc(talkPost.id))
    .limit(2000);
  const [read] = await db.select().from(talkTopicRead).where(and(eq(talkTopicRead.topicId, id), eq(talkTopicRead.userId, userId)));
  const dRows = await db.select().from(talkDecision).where(eq(talkDecision.topicId, id)).orderBy(desc(talkDecision.createdAt), desc(talkDecision.id));
  const refs = await decisionRefs(db, projectId, dRows, access);
  const decisions = dRows.map((r, i) => decisionDto(r, i > 0, refs.get(r.id) ?? null));
  const results = await resultDtos(db, await db.select().from(talkResult).where(eq(talkResult.topicId, id)).orderBy(desc(talkResult.setAt), desc(talkResult.id)).limit(50));
  return { topic: (await topicDtos(db, [t]))[0]!, decisions, results, posts: await postDtos(db, posts), readAt: iso(read?.readAt ?? null) };
}

const encode = (c: { t: string; i: string }) => Buffer.from(JSON.stringify(c)).toString('base64url');
function decode(s: string | undefined) {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return typeof c.t === 'string' && typeof c.i === 'string' && !Number.isNaN(Date.parse(c.t)) ? (c as { t: string; i: string }) : null;
  } catch {
    return null;
  }
}

/** Chat: neueste zuerst laden, angezeigt alt → neu; „ältere laden“ über den Cursor */
export async function chat(projectId: string, opts: { before?: string; limit: number }): Promise<ChatPageDto> {
  const cur = decode(opts.before);
  const rows = await db
    .select()
    .from(talkMessage)
    .where(
      and(
        eq(talkMessage.projectId, projectId),
        isNull(talkMessage.deletedAt),
        cur ? or(lt(talkMessage.createdAt, new Date(cur.t)), and(eq(talkMessage.createdAt, new Date(cur.t)), lt(talkMessage.id, cur.i))) : undefined,
      ),
    )
    .orderBy(desc(talkMessage.createdAt), desc(talkMessage.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const oldest = page.at(-1);
  return {
    items: (await messageDtos(db, page)).reverse(),
    before: rows.length > opts.limit && oldest ? encode({ t: oldest.createdAt.toISOString(), i: oldest.id }) : null,
  };
}

export async function state(projectId: string, userId: string, access?: Access): Promise<TalkStateDto> {
  const [s] = await db.select().from(talkSetting).where(and(eq(talkSetting.projectId, projectId), eq(talkSetting.userId, userId)));
  const [c] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(talkMessage)
    .where(
      and(
        eq(talkMessage.projectId, projectId),
        isNull(talkMessage.deletedAt),
        or(isNull(talkMessage.authorId), ne(talkMessage.authorId, userId)),
        s?.chatReadAt ? gt(talkMessage.createdAt, s.chatReadAt) : undefined,
        // der Chat ist projektweit (Allgemein) – ohne Sicht darauf nichts zu zählen
        access && !access.general ? sql`false` : undefined,
      ),
    );
  const [t] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(talkTopic)
    .leftJoin(talkTopicRead, and(eq(talkTopicRead.topicId, talkTopic.id), eq(talkTopicRead.userId, userId)))
    .where(
      and(
        eq(talkTopic.projectId, projectId),
        isNull(talkTopic.deletedAt),
        isNull(talkTopic.resolvedAt),
        or(isNull(talkTopic.lastAuthorId), ne(talkTopic.lastAuthorId, userId)),
        or(isNull(talkTopicRead.readAt), lt(talkTopicRead.readAt, talkTopic.lastActivityAt)),
        access ? areaCondition(access, talkTopic.areaId) : undefined,
      ),
    );
  return { level: (s?.level ?? 'all') as TalkLevel, chatReadAt: iso(s?.chatReadAt ?? null), chatUnread: c?.n ?? 0, topicsUnread: t?.n ?? 0 };
}

/* ---------- Themen ---------- */

async function emitTopic(tx: Tx, ctx: ProjectCtx, opId: string | null, dto: TopicDto, meta?: Record<string, unknown> | null) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.topic.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: meta ?? null, area: dto.areaId });
}

/** Bereich eines Themas (P15) – Antworten gehören zu ihrem Thema, der Chat zu „Allgemein“ */
async function topicArea(tx: Tx, topicId: string): Promise<string | null> {
  const [r] = await tx.select({ areaId: talkTopic.areaId }).from(talkTopic).where(eq(talkTopic.id, topicId));
  return r?.areaId ?? null;
}

async function markRead(tx: Tx, topicId: string, userId: string, at: Date) {
  await tx
    .insert(talkTopicRead)
    .values({ topicId, userId, readAt: at })
    .onConflictDoUpdate({ target: [talkTopicRead.topicId, talkTopicRead.userId], set: { readAt: sql`greatest(${talkTopicRead.readAt}, ${at.toISOString()}::timestamptz)` } });
}

async function idTaken(tx: Tx, id: string) {
  const hits = await tx.execute<{ n: number }>(
    sql`select 1 as n from talk_topic where id = ${id} union all select 1 from talk_post where id = ${id} union all select 1 from talk_message where id = ${id} limit 1`,
  );
  return (hits as unknown as unknown[]).length > 0;
}

export async function createTopic(ctx: ProjectCtx, input: { opId: string; id: string; title: string; body: string; bodyDoc?: TalkContent['bodyDoc']; attachmentIds?: string[]; areaId?: string | null; decisionNeeded?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<TopicDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    if (await idTaken(tx, input.id)) throw unprocessable('Diese ID ist schon vergeben.');
    const prepared = await content(tx, ctx, 'topic', input.id, input);
    const mentions = await validMentions(tx, ctx.projectId, prepared.body);
    const areaId = await assertArea(tx, ctx, input.areaId);
    const now = new Date();
    await tx.insert(talkTopic).values({
      id: input.id,
      areaId,
      workspaceId: ctx.workspaceId,
      projectId: ctx.projectId,
      title: input.title,
      body: prepared.body, bodyDoc: prepared.bodyDoc,
      mentions,
      decisionNeeded: !!input.decisionNeeded,
      authorId: ctx.actor.id,
      lastAuthorId: ctx.actor.id,
      lastActivityAt: now,
      createdAt: now,
    });
    await markRead(tx, input.id, ctx.actor.id, now);
    const dto = await topicDtoTx(tx, input.id);
    await emitTopic(tx, ctx, opId, dto, { action: 'topic-created', name: input.title });
    await notifyTalk(tx, ctx, { mentions, general: 'topic', title: input.title, body: prepared.body, topicId: input.id, source: input.id });
    await touchActivity(tx, ctx.projectId);
    return dto;
  });
}

async function lockTopic(tx: Tx, projectId: string, id: string) {
  const [row] = await tx.select().from(talkTopic).where(and(eq(talkTopic.projectId, projectId), eq(talkTopic.id, id))).for('update');
  if (!row || row.deletedAt) throw notFound('Dieses Thema gibt es nicht mehr.');
  return row;
}

const own = (ctx: Ctx, authorId: string | null) => {
  if (authorId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Nur die Autorin bzw. der Autor oder die Projektleitung.');
};

/** Titel/Text ändern (Autorin oder Leitung); erledigt/wieder öffnen (alle) */
export async function updateTopic(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number; patch: { title?: string; body?: string; bodyDoc?: TalkContent['bodyDoc']; attachmentIds?: string[]; resolved?: boolean; decisionNeeded?: boolean } }) {
  const { opId, ...request } = input;
  return runOperation<TopicDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockTopic(tx, ctx.projectId, id);
    if (!ctxSees(ctx,row.areaId)) throw notFound();
    const { title, resolved, decisionNeeded } = input.patch;
    let { body } = input.patch;
    const changingBody = body !== undefined || input.patch.bodyDoc !== undefined || input.patch.attachmentIds !== undefined;
    if (changingBody) own(ctx, row.authorId);
    const prepared = changingBody ? await content(tx, ctx, 'topic', id, { ...input.patch, body: body ?? row.body, bodyDoc: input.patch.bodyDoc === undefined && body === undefined ? row.bodyDoc : input.patch.bodyDoc }) : null;
    if (prepared) body = prepared.body;
    const editing = title !== undefined || changingBody;
    if (editing) {
      own(ctx, row.authorId);
      if (row.version !== input.expectedVersion) throw versionConflict(await topicDtoTx(tx, id));
    }
    const mentions = body !== undefined ? await validMentions(tx, ctx.projectId, body) : row.mentions;
    const resolving = resolved !== undefined && resolved !== !!row.resolvedAt;
    await tx
      .update(talkTopic)
      .set({
        title: title ?? row.title,
        body: body ?? row.body,
        bodyDoc: prepared ? prepared.bodyDoc : row.bodyDoc,
        mentions,
        editedAt: editing ? new Date() : row.editedAt,
        resolvedAt: resolving ? (resolved ? new Date() : null) : row.resolvedAt,
        resolvedBy: resolving ? (resolved ? ctx.actor.id : null) : row.resolvedBy,
        decisionNeeded: decisionNeeded ?? row.decisionNeeded,
        version: row.version + 1,
      })
      .where(eq(talkTopic.id, id));
    const added = mentions.filter((m) => !row.mentions.includes(m));
    if (added.length) await notifyTalk(tx, ctx, { mentions: added, general: null, title: title ?? row.title, body: body ?? row.body, topicId: id, source: id });
    const dto = await topicDtoTx(tx, id);
    await emitTopic(tx, ctx, opId, dto, resolving ? { action: resolved ? 'topic-resolved' : 'topic-reopened', name: dto.title } : null);
    return dto;
  });
}

/** ADR 0210: ein Gespräch mit Beiträgen anderer kommt nicht in einen privaten Bereich (es würde für sie verschwinden) */
async function assertPrivateTopic(tx: Tx, projectId: string, topicId: string, areaId: string | null) {
  if (!areaId) return;
  const [a] = await tx.select({ visibility: schema.area.visibility, ownerId: schema.area.ownerId }).from(schema.area).where(and(eq(schema.area.projectId, projectId), eq(schema.area.id, areaId)));
  if (a?.visibility !== 'private') return;
  const [t] = await tx.select({ authorId: talkTopic.authorId }).from(talkTopic).where(eq(talkTopic.id, topicId));
  const [other] = await tx.select({ id: talkPost.id }).from(talkPost).where(and(eq(talkPost.topicId, topicId), sql`${talkPost.authorId} is distinct from ${a.ownerId}`)).limit(1);
  const [decision] = await tx.select({id:talkDecision.id}).from(talkDecision).where(and(eq(talkDecision.topicId,topicId),sql`${talkDecision.decidedBy} is distinct from ${a.ownerId}`)).limit(1);
  const [result] = await tx.select({id:talkResult.id}).from(talkResult).where(and(eq(talkResult.topicId,topicId),sql`${talkResult.setBy} is distinct from ${a.ownerId}`)).limit(1);
  if ((t && t.authorId !== a.ownerId) || other || decision || result) throw unprocessable('Gespräche mit Beiträgen anderer können nicht in deinen privaten Bereich.', { areaId: ['Beiträge anderer'] });
}

/** Thema einem Bereich zuordnen (P14; null = Allgemein) – alle im Projekt */
export async function assignTopicArea(ctx: ProjectCtx, id: string, input: { opId: string; areaId: string | null }) {
  await authorizeTopicAreaMove(ctx, id);
  const { opId, ...request } = input;
  return runOperation<TopicDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.area', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockTopic(tx, ctx.projectId, id);
    if (!ctxSees(ctx, row.areaId)) throw notFound();
    const areaId = await assertArea(tx, ctx, input.areaId);
    if (!ctxSees(ctx, areaId)) throw notFound();
    if (row.areaId !== areaId) await assertPrivateTopic(tx, ctx.projectId, id, areaId);
    await tx.update(talkTopic).set({ areaId, version: row.version + 1 }).where(eq(talkTopic.id, id));
    const dto = await topicDtoTx(tx, id);
    await emitTopic(tx, ctx, opId, dto);
    if (row.areaId !== areaId) {
      const posts = await tx.select({ id: talkPost.id }).from(talkPost).where(eq(talkPost.topicId, id));
      await retagEvents(tx, ctx.projectId, [id, ...posts.map((p) => p.id)], areaId);
      await emitAccessChanged(tx, ctx, opId);
    }
    return dto;
  });
}

/** Validate access before operation replay, including the legacy area route. */
async function authorizeTopicAreaMove(ctx: Ctx, id: string) {
  const [row] = await db.select().from(talkTopic).where(and(eq(talkTopic.workspaceId,ctx.workspaceId),eq(talkTopic.projectId,ctx.projectId),eq(talkTopic.id,id),isNull(talkTopic.deletedAt)));
  if (!row || !ctxSees(ctx,row.areaId)) throw notFound();
  if (ctx.role === 'guest' || ctx.access?.guest || stageOf(ctx.access) !== 'edit') throw forbidden();
}
export async function moveTopicArea(ctx: Ctx, id: string, input: {opId:string;expectedVersion:number;sourceAreaId:string|null;areaId:string|null}) {
  await authorizeTopicAreaMove(ctx,id);
  return runOperation<import('@werft/contracts').BusinessAreaMoveResult>({scope:ctx.workspaceId,actorId:ctx.actor.id,opId:input.opId,kind:'talk.topic.area-move',request:{id,...input}},200,async tx=>{
    const row=await lockTopic(tx,ctx.projectId,id);
    if (!ctxSees(ctx,row.areaId)) throw notFound();
    if (row.version!==input.expectedVersion) throw versionConflict(await topicDtoTx(tx,id));
    if (row.areaId!==input.sourceAreaId) throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    const areaId=await assertArea(tx,ctx,input.areaId);
    if (!ctxSees(ctx,areaId)) throw notFound();
    if (areaId!==row.areaId) await assertPrivateTopic(tx,ctx.projectId,id,areaId);
    await tx.update(talkTopic).set({areaId,version:row.version+1}).where(and(eq(talkTopic.workspaceId,ctx.workspaceId),eq(talkTopic.id,id)));
    const posts=await tx.select({id:talkPost.id}).from(talkPost).where(eq(talkPost.topicId,id));
    await retagEvents(tx,ctx.projectId,[id,...posts.map(p=>p.id)],areaId);
    await emitTopic(tx,ctx,input.opId,await topicDtoTx(tx,id));
    await emitAccessChanged(tx,ctx,input.opId);
    return {items:[{id,areaId,version:row.version+1}]};
  });
}

/** Bereich aufgelöst: Themen eine Ebene nach oben (in der Operation des Bereichs) */
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(talkTopic).set({ areaId: to, version: sql`${talkTopic.version} + 1` }).where(and(eq(talkTopic.projectId, projectId), eq(talkTopic.areaId, from)));
}

export async function removeTopic(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.remove', request: { id } }, 200, async (tx) => {
    const row = await lockTopic(tx, ctx.projectId, id);
    own(ctx, row.authorId);
    await tx.update(talkTopic).set({ deletedAt: new Date() }).where(eq(talkTopic.id, id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.topic.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId });
    return { id };
  });
}

export async function readTopic(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ readAt: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.read', request: { id } }, 200, async (tx) => {
    const [row] = await tx.select({ id: talkTopic.id }).from(talkTopic).where(and(eq(talkTopic.projectId, ctx.projectId), eq(talkTopic.id, id), isNull(talkTopic.deletedAt)));
    if (!row) throw notFound('Dieses Thema gibt es nicht mehr.');
    const now = new Date();
    await markRead(tx, id, ctx.actor.id, now);
    return { readAt: now.toISOString() };
  });
}

/* ---------- Antworten ---------- */

/** Antworten; eine Antwort auf ein erledigtes Thema öffnet es wieder */
export async function createPost(ctx: ProjectCtx, topicId: string, input: { opId: string; id: string } & TalkContent) {
  const { opId, ...request } = input;
  return runOperation<PostDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.post.create', request: { topicId, ...request } }, 201, (tx) => insertPost(tx, ctx, opId, topicId, input));
}

/** Antwort innerhalb einer laufenden Operation (auch für „Aufgabe aus Beitrag“ mit Hinweis, ADR 0215) */
export async function insertPost(tx: Tx, ctx: ProjectCtx, opId: string, topicId: string, input: { id: string } & TalkContent): Promise<PostDto> {
  {
    const topic = await lockTopic(tx, ctx.projectId, topicId);
    if (!ctxSees(ctx, topic.areaId)) throw notFound();
    if (await idTaken(tx, input.id)) throw unprocessable('Diese ID ist schon vergeben.');
    const prepared = await content(tx, ctx, 'post', input.id, input);
    const mentions = await validMentions(tx, ctx.projectId, prepared.body);
    const now = new Date();
    await tx.insert(talkPost).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, topicId, body: prepared.body, bodyDoc: prepared.bodyDoc, mentions, authorId: ctx.actor.id, createdAt: now });
    // Zähler und „zuletzt“ ohne neue Version (wie Zähler an Aufgaben)
    await tx
      .update(talkTopic)
      .set({ replyCount: topic.replyCount + 1, lastActivityAt: now, lastAuthorId: ctx.actor.id, ...(topic.resolvedAt ? { resolvedAt: null, resolvedBy: null, version: topic.version + 1 } : {}) })
      .where(eq(talkTopic.id, topicId));
    await markRead(tx, topicId, ctx.actor.id, now);
    const dto = await postDtoTx(tx, input.id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.post.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: await topicArea(tx, dto.topicId) });
    await emitTopic(tx, ctx, opId, await topicDtoTx(tx, topicId), topic.resolvedAt ? { action: 'topic-reopened', name: topic.title } : null);
    await notifyTalk(tx, ctx, { mentions, general: 'reply', title: topic.title, body: prepared.body, topicId, source: input.id });
    await touchActivity(tx, ctx.projectId);
    return dto;
  }
}

async function lockPost(tx: Tx, projectId: string, id: string) {
  const [row] = await tx.select().from(talkPost).where(and(eq(talkPost.projectId, projectId), eq(talkPost.id, id))).for('update');
  if (!row || row.deletedAt) throw notFound('Diese Antwort gibt es nicht mehr.');
  return row;
}

export async function updatePost(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number } & TalkContent) {
  const { opId, ...request } = input;
  return runOperation<PostDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.post.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockPost(tx, ctx.projectId, id);
    own(ctx, row.authorId);
    if (row.version !== input.expectedVersion) throw versionConflict(await postDtoTx(tx, id));
    const prepared = await content(tx, ctx, 'post', id, input);
    const mentions = await validMentions(tx, ctx.projectId, prepared.body);
    await tx.update(talkPost).set({ body: prepared.body, bodyDoc: prepared.bodyDoc, mentions, editedAt: new Date(), version: row.version + 1 }).where(eq(talkPost.id, id));
    const added = mentions.filter((m) => !row.mentions.includes(m));
    if (added.length) {
      const [t] = await tx.select({ title: talkTopic.title }).from(talkTopic).where(eq(talkTopic.id, row.topicId));
      await notifyTalk(tx, ctx, { mentions: added, general: null, title: t?.title ?? '', body: prepared.body, topicId: row.topicId, source: id });
    }
    const dto = await postDtoTx(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.post.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: await topicArea(tx, dto.topicId) });
    return dto;
  });
}

export async function removePost(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.post.remove', request: { id } }, 200, async (tx) => {
    const row = await lockPost(tx, ctx.projectId, id);
    own(ctx, row.bot ? row.askedBy : row.authorId);
    const topic = await lockTopic(tx, ctx.projectId, row.topicId);
    await tx.update(talkPost).set({ deletedAt: new Date() }).where(eq(talkPost.id, id));
    await tx.update(talkTopic).set({ replyCount: Math.max(0, topic.replyCount - 1) }).where(eq(talkTopic.id, topic.id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.post.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id, topicId: row.topicId }, area: topic.areaId });
    await emitTopic(tx, ctx, opId, await topicDtoTx(tx, topic.id));
    return { id };
  });
}

/* ---------- Chat ---------- */

const CHAT_TITLE = 'Projektchat';

export async function createMessage(ctx: ProjectCtx, input: { opId: string; id: string } & TalkContent) {
  const { opId, ...request } = input;
  return runOperation<ChatMessageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.message.create', request: { projectId: ctx.projectId, ...request } }, 201, (tx) => insertMessage(tx, ctx, opId, input));
}

/** Chatnachricht innerhalb einer laufenden Operation (ADR 0215) */
export async function insertMessage(tx: Tx, ctx: ProjectCtx, opId: string, input: { id: string } & TalkContent): Promise<ChatMessageDto> {
  {
    if (await idTaken(tx, input.id)) throw unprocessable('Diese ID ist schon vergeben.');
    const prepared = await content(tx, ctx, 'message', input.id, input);
    const mentions = await validMentions(tx, ctx.projectId, prepared.body);
    const now = new Date();
    await tx.insert(talkMessage).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, body: prepared.body, mentions, authorId: ctx.actor.id, createdAt: now });
    // Eigene Nachricht = bis hierhin gelesen
    await tx
      .insert(talkSetting)
      .values({ projectId: ctx.projectId, userId: ctx.actor.id, chatReadAt: now })
      .onConflictDoUpdate({ target: [talkSetting.projectId, talkSetting.userId], set: { chatReadAt: sql`greatest(${talkSetting.chatReadAt}, ${now.toISOString()}::timestamptz)` } });
    const dto = await messageDtoTx(tx, input.id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.message.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, area: null });
    await notifyTalk(tx, ctx, { mentions, general: null, title: CHAT_TITLE, body: prepared.body, messageId: input.id, source: input.id });
    await touchActivity(tx, ctx.projectId);
    return dto;
  }
}

async function lockMessage(tx: Tx, projectId: string, id: string) {
  const [row] = await tx.select().from(talkMessage).where(and(eq(talkMessage.projectId, projectId), eq(talkMessage.id, id))).for('update');
  if (!row || row.deletedAt) throw notFound('Diese Nachricht gibt es nicht mehr.');
  return row;
}

export async function updateMessage(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number } & TalkContent) {
  const { opId, ...request } = input;
  return runOperation<ChatMessageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.message.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockMessage(tx, ctx.projectId, id);
    own(ctx, row.authorId);
    if (row.version !== input.expectedVersion) throw versionConflict(await messageDtoTx(tx, id));
    const prepared = await content(tx, ctx, 'message', id, input);
    const mentions = await validMentions(tx, ctx.projectId, prepared.body);
    await tx.update(talkMessage).set({ body: prepared.body, mentions, editedAt: new Date(), version: row.version + 1 }).where(eq(talkMessage.id, id));
    const added = mentions.filter((m) => !row.mentions.includes(m));
    if (added.length) await notifyTalk(tx, ctx, { mentions: added, general: null, title: CHAT_TITLE, body: prepared.body, messageId: id, source: id });
    const dto = await messageDtoTx(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.message.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: null });
    return dto;
  });
}

export async function removeMessage(ctx: Ctx, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.message.remove', request: { id } }, 200, async (tx) => {
    const row = await lockMessage(tx, ctx.projectId, id);
    own(ctx, row.bot ? row.askedBy : row.authorId);
    await tx.update(talkMessage).set({ deletedAt: new Date() }).where(eq(talkMessage.id, id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.message.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: null });
    return { id };
  });
}

export async function readChat(ctx: ProjectCtx, opId: string, at?: string) {
  return runOperation<{ chatReadAt: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.chat.read', request: { projectId: ctx.projectId, at } }, 200, async (tx) => {
    // Nie in der Zukunft: höchstens „jetzt“
    const now = new Date();
    const when = at && new Date(at) < now ? new Date(at) : now;
    const [row] = await tx
      .insert(talkSetting)
      .values({ projectId: ctx.projectId, userId: ctx.actor.id, chatReadAt: when })
      .onConflictDoUpdate({ target: [talkSetting.projectId, talkSetting.userId], set: { chatReadAt: sql`greatest(${talkSetting.chatReadAt}, ${when.toISOString()}::timestamptz)` } })
      .returning();
    await notifyInbox(tx, ctx.actor.id);
    return { chatReadAt: row!.chatReadAt!.toISOString() };
  });
}

export async function setLevel(ctx: ProjectCtx, input: { opId: string; level: TalkLevel }) {
  return runOperation<{ level: TalkLevel }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'talk.level', request: { projectId: ctx.projectId, level: input.level } }, 200, async (tx) => {
    await tx
      .insert(talkSetting)
      .values({ projectId: ctx.projectId, userId: ctx.actor.id, level: input.level })
      .onConflictDoUpdate({ target: [talkSetting.projectId, talkSetting.userId], set: { level: input.level } });
    return { level: input.level };
  });
}

/* ---------- Reaktionen ---------- */

const tables = { topic: talkTopic, post: talkPost, message: talkMessage } as const;
const removedText = { topic: 'Dieses Thema gibt es nicht mehr.', post: 'Diese Antwort gibt es nicht mehr.', message: 'Diese Nachricht gibt es nicht mehr.' } as const;

async function emitTarget(tx: Tx, ctx: ProjectCtx, opId: string, kind: TalkKind, id: string) {
  if (kind === 'topic') return emitTopic(tx, ctx, opId, await topicDtoTx(tx, id));
  if (kind === 'post') {
    const payload = await postDtoTx(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.post.changed', actorId: ctx.actor.id, opId, entityId: id, payload, area: await topicArea(tx, payload.topicId) });
  } else {
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.message.changed', actorId: ctx.actor.id, opId, entityId: id, payload: await messageDtoTx(tx, id), area: null });
  }
}

/** Reaktion als Delta (parallele Reaktionen verschiedener Personen überschreiben sich nicht) */
export async function react(ctx: ProjectCtx, kind: TalkKind, id: string, input: { opId: string; emoji: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ id: string; reactions: ReactionDto[] }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: `talk.${kind}.react`, request: { id, ...request } }, 200, async (tx) => {
    const t = tables[kind];
    const [row] = await tx.select({ id: t.id }).from(t).where(and(eq(t.projectId, ctx.projectId), eq(t.id, id), isNull(t.deletedAt)));
    if (!row) throw notFound(removedText[kind]);
    if (input.on) await tx.insert(talkReaction).values({ targetId: id, projectId: ctx.projectId, userId: ctx.actor.id, emoji: input.emoji }).onConflictDoNothing();
    else await tx.delete(talkReaction).where(and(eq(talkReaction.targetId, id), eq(talkReaction.userId, ctx.actor.id), eq(talkReaction.emoji, input.emoji)));
    await emitTarget(tx, ctx, opId, kind, id);
    return { id, reactions: (await reactionsFor(tx, [id])).get(id) ?? [] };
  });
}

/* ---------- Aus einer Nachricht eine Aufgabe ---------- */

const fmtDay = (d: Date) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });

/**
 * Aufgabe aus Thema, Antwort oder Chat-Nachricht: Titel frei, Beschreibung = Text mit Herkunft. Die Nachricht
 * merkt sich die Aufgabe (Link in beide Richtungen); ein zweites Mal geht nicht.
 */
export async function toTask(ctx: ProjectCtx, kind: TalkKind, id: string, input: { opId: string; title: string; listId?: string; safeList?: boolean; quote?: string; reply?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ task: TaskDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: `talk.${kind}.task`, request: { id, ...request } }, 201, async (tx) => {
    const t = tables[kind];
    const [row] = await tx
      .select({ id: t.id, body: t.body, authorId: t.authorId, createdAt: t.createdAt, taskId: t.taskId, deletedAt: t.deletedAt })
      .from(t)
      .where(and(eq(t.projectId, ctx.projectId), eq(t.id, id)))
      .for('update');
    if (!row || row.deletedAt) throw notFound(removedText[kind]);
    if (row.taskId) {
      const [existing] = await tx.select({ id: schema.task.id }).from(schema.task).where(and(eq(schema.task.id, row.taskId), isNull(schema.task.archivedAt)));
      if (existing) throw unprocessable('Daraus wurde schon eine Aufgabe gemacht.');
    }
    const [author] = row.authorId ? await tx.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, row.authorId)) : [];
    let where = 'Projektchat';
    let sourceArea: string | null = null;
    if (kind !== 'message') {
      const topicId = kind === 'topic' ? id : (await tx.select({ topicId: talkPost.topicId }).from(talkPost).where(eq(talkPost.id, id)))[0]!.topicId;
      const [topic] = await tx.select({ title: talkTopic.title, areaId: talkTopic.areaId }).from(talkTopic).where(eq(talkTopic.id, topicId));
      where = `Thema „${topic?.title ?? ''}“`;
      sourceArea = topic?.areaId ?? null;
    }
    const source = kind === 'topic' ? await topicDtoTx(tx, id) : kind === 'post' ? await postDtoTx(tx, id) : null;
    // Die Herkunft bleibt verknüpft; Linkziele dürfen beim Übernehmen als Aufgaben-Klartext nicht verloren gehen.
    const withLinks = (n: DescriptionNode): DescriptionNode => {
      const href = n.marks?.find(m => m.type === 'link')?.attrs?.href;
      return { ...n, ...(n.text && href && n.text !== href ? { text: `${n.text} (${href})` } : {}), ...(n.content ? { content: n.content.map(withLinks) } : {}) };
    };
    const full = (await excerptOfFull(tx, ctx.projectId, source?.bodyDoc ? descriptionText(withLinks(source.bodyDoc)) : row.body)).trim();
    // ADR 0215: markierte Stelle muss im Beitrag stehen (unabhängig von Leerraum, Satzzeichen, Erwähnungs-@)
    if (input.quote && !loose(full).includes(loose(input.quote))) throw unprocessable('Die markierte Stelle steht so nicht (mehr) im Beitrag. Bitte neu markieren.', { quote: ['passt nicht'] });
    const text = input.quote ?? full;
    const description = `${text}\n\n— Aus ${where}, ${author?.name ?? 'Unbekannt'}, ${fmtDay(row.createdAt)}`;
    const task = await insertTask(tx, ctx, opId, { origin: 'content', title: input.title, listId: input.listId, description: description.slice(0, 100_000) }, { areaId: sourceArea, createList: !!input.safeList });
    await tx.update(t).set({ taskId: task.id }).where(eq(t.id, id));
    await emitTarget(tx, ctx, opId, kind, id);
    if (input.reply) {
      // Hinweis dort, wo die Rückfrage stand: im Thema als Antwort, im Chat als Nachricht – erwähnt die Person
      const [p] = await tx.select({ key: schema.project.key }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
      const mention = row.authorId && row.authorId !== ctx.actor.id ? `<@${row.authorId}> ` : '';
      const body = `${mention}Daraus ist eine Aufgabe entstanden: „${task.title}“ (${p?.key ?? ''}-${task.number}).`;
      if (kind === 'message') await insertMessage(tx, ctx, opId, { id: randomUUID(), body });
      else {
        const topicId = kind === 'topic' ? id : (await tx.select({ topicId: talkPost.topicId }).from(talkPost).where(eq(talkPost.id, id)))[0]!.topicId;
        await insertPost(tx, ctx, opId, topicId, { id: randomUUID(), body });
      }
    }
    return { task };
  });
}

/** Vergleich einer Markierung mit dem Text – unabhängig von Leerraum, Satzzeichen und Erwähnungs-@ (ADR 0215) */
const loose = (s: string) => s.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu, '');

/** Ganzer Text mit Erwähnungen als Namen (für die Aufgabenbeschreibung) */
async function excerptOfFull(q: Q, projectId: string, body: string): Promise<string> {
  const ids = [...body.matchAll(/<@([A-Za-z0-9_-]{1,100})>/g)].map((m) => m[1]!);
  const names = new Map<string, string>();
  if (ids.length) {
    const rows = await q
      .select({ id: schema.user.id, name: schema.user.name })
      .from(schema.user)
      .innerJoin(projectMember, and(eq(projectMember.userId, schema.user.id), eq(projectMember.projectId, projectId)))
      .where(inArray(schema.user.id, ids));
    for (const r of rows) names.set(r.id, r.name);
  }
  return body.replace(/<@([A-Za-z0-9_-]{1,100})>/g, (_, uid: string) => `@${names.get(uid) ?? 'jemand'}`);
}

/**
 * Audit F10: Herkunft einer Aufgabe in den Gesprächen (Thema, Antwort oder Chat, aus denen sie entstand) – für den
 * Rückweg aus den Aufgabendetails. Nur Sichtbares, nichts Gelöschtes.
 */
export async function originsOfTask(q: Tx | typeof db, projectId: string, taskId: string, access?: Access): Promise<TaskLinkDto[]> {
  const topics = await q
    .select({ id: talkTopic.id, title: talkTopic.title })
    .from(talkTopic)
    .where(and(eq(talkTopic.projectId, projectId), eq(talkTopic.taskId, taskId), isNull(talkTopic.deletedAt), access ? areaCondition(access, talkTopic.areaId) : undefined));
  const posts = await q
    .select({ id: talkPost.id, topicId: talkTopic.id, title: talkTopic.title })
    .from(talkPost)
    .innerJoin(talkTopic, eq(talkTopic.id, talkPost.topicId))
    .where(and(eq(talkPost.projectId, projectId), eq(talkPost.taskId, taskId), isNull(talkPost.deletedAt), isNull(talkTopic.deletedAt), access ? areaCondition(access, talkTopic.areaId) : undefined));
  // Projektchat gehört zu „Allgemein“
  const messages = access && !access.full && !access.general ? [] : await q
    .select({ id: talkMessage.id, body: talkMessage.body })
    .from(talkMessage)
    .where(and(eq(talkMessage.projectId, projectId), eq(talkMessage.taskId, taskId), isNull(talkMessage.deletedAt)));
  const decided = await q
    .select({ id: talkTopic.id, title: talkTopic.title })
    .from(talkDecision)
    .innerJoin(talkTopic, eq(talkTopic.id, talkDecision.topicId))
    .where(and(eq(talkDecision.projectId, projectId), eq(talkDecision.taskId, taskId), isNull(talkTopic.deletedAt), access ? areaCondition(access, talkTopic.areaId) : undefined));
  return [
    ...topics.map((x) => ({ kind: 'topic' as const, id: x.id, topicId: x.id, title: x.title })),
    ...decided.filter((x) => !topics.some((t) => t.id === x.id)).map((x) => ({ kind: 'topic' as const, id: x.id, topicId: x.id, title: x.title })),
    ...posts.map((x) => ({ kind: 'post' as const, id: x.id, topicId: x.topicId, title: x.title })),
    ...messages.map((x) => ({ kind: 'message' as const, id: x.id, topicId: null, title: x.body.replace(/<@[^>]+>/g, '@').replace(/\s+/g, ' ').slice(0, 80) })),
  ];
}


/* ---------- Entscheidungen (Audit 0.36 F09) ---------- */

/**
 * Entscheidung festhalten: Text, wer, wann, optional Bezug auf Notiz oder Datei (mit aktueller Fassung) und eine
 * Folgeaufgabe. Das Thema gilt danach als erledigt; eine spätere Entscheidung kommt dazu und löst diese ab. Der Bezug
 * wird zusätzlich verknüpft (ADR 0031) – so führt die Notiz bzw. Datei zur Entscheidung zurück.
 */
export async function recordDecision(
  ctx: ProjectCtx,
  topicId: string,
  input: { opId: string; id: string; text: string; ref?: { kind: 'page' | 'file'; id: string } | null; followUp?: { title: string; listId?: string; safeList?: boolean } },
) {
  const { opId, ...request } = input;
  return runOperation<DecisionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.topic.decide', request: { topicId, ...request } }, 201, async (tx) => {
    const row = await lockTopic(tx, ctx.projectId, topicId);
    if (!ctxSees(ctx,row.areaId)) throw notFound();
    if (await idTaken(tx, input.id)) throw unprocessable('Diese ID ist schon vergeben.');
    const [dup] = await tx.select({ id: talkDecision.id }).from(talkDecision).where(eq(talkDecision.id, input.id));
    if (dup) throw unprocessable('Diese ID ist schon vergeben.');
    let ref: { kind: 'page' | 'file'; id: string; title: string; versionId: string | null; versionNumber: number | null } | null = null;
    if (input.ref) {
      const at = await areaOf(tx, input.ref.kind, input.ref.id);
      if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, at.areaId)) throw notFound('Diesen Inhalt gibt es nicht (mehr).');
      if (input.ref.kind === 'file') {
        const [f] = await tx.select({ name: schema.file.name, deletedAt: schema.file.deletedAt, cur: schema.file.currentVersionId }).from(schema.file).where(eq(schema.file.id, input.ref.id));
        if (!f || f.deletedAt) throw notFound('Diese Datei gibt es nicht (mehr).');
        const [v] = f.cur ? await tx.select({ id: schema.fileVersion.id, number: schema.fileVersion.number }).from(schema.fileVersion).where(eq(schema.fileVersion.id, f.cur)) : [];
        ref = { kind: 'file', id: input.ref.id, title: f.name, versionId: v?.id ?? null, versionNumber: v?.number ?? null };
      } else {
        const [p] = await tx.select({ title: schema.docPage.title, archivedAt: schema.docPage.archivedAt }).from(schema.docPage).where(eq(schema.docPage.id, input.ref.id));
        if (!p || p.archivedAt) throw notFound('Diese Seite gibt es nicht (mehr).');
        const [v] = await tx
          .select({ id: schema.docVersion.id, number: schema.docVersion.number })
          .from(schema.docVersion)
          .where(eq(schema.docVersion.pageId, input.ref.id))
          .orderBy(desc(schema.docVersion.number))
          .limit(1);
        ref = { kind: 'page', id: input.ref.id, title: p.title, versionId: v?.id ?? null, versionNumber: v?.number ?? null };
      }
      await addLinkTx(tx, ctx, opId, { kind: 'topic', id: topicId }, { kind: ref.kind, id: ref.id }, [row.areaId, at.areaId]);
    }
    let taskId: string | null = null;
    if (input.followUp) {
      const task = await insertTask(tx, ctx, opId, {
        origin: 'content', title: input.followUp.title,
        listId: input.followUp.listId,
        description: `Folgeaufgabe der Entscheidung im Thema „${row.title}“:\n\n${input.text}`.slice(0, 100_000),
      }, { areaId: row.areaId, createList: !!input.followUp.safeList });
      taskId = task.id;
    }
    const now = new Date();
    await tx.insert(talkDecision).values({
      id: input.id,
      workspaceId: ctx.workspaceId,
      projectId: ctx.projectId,
      topicId,
      text: input.text,
      decidedBy: ctx.actor.id,
      refKind: ref?.kind ?? null,
      refId: ref?.id ?? null,
      refTitle: ref?.title ?? null,
      refVersionId: ref?.versionId ?? null,
      refVersionNumber: ref?.versionNumber ?? null,
      taskId,
      createdAt: now,
    });
    // entschieden = erledigt; die Entscheidung bleibt auch, wenn das Thema später wieder aufgeht
    await tx
      .update(talkTopic)
      .set({ resolvedAt: row.resolvedAt ?? now, resolvedBy: row.resolvedAt ? row.resolvedBy : ctx.actor.id, decisionNeeded: true, lastActivityAt: now, lastAuthorId: ctx.actor.id, version: row.version + 1 })
      .where(eq(talkTopic.id, topicId));
    const dto = await topicDtoTx(tx, topicId);
    await emitTopic(tx, ctx, opId, dto, { action: 'topic-decided', name: row.title, text: input.text.slice(0, 200) });
    await touchActivity(tx, ctx.projectId);
    const [d] = await tx.select().from(talkDecision).where(eq(talkDecision.id, input.id));
    return decisionDto(d!, false, ref ? { ...ref, available: true, folderId: null } : null);
  });
}

/** Audit 0.36 F07: Themen mit ausstehender Entscheidung (nötig, noch keine festgehalten) – Bereich und Sicht wie überall */
export async function pendingDecisions(q: Q, projectId: string, access?: Access, scope?: AreaScope): Promise<{ n: number; items: { id: string; title: string }[] }> {
  const where = and(
    eq(talkTopic.projectId, projectId),
    isNull(talkTopic.deletedAt),
    eq(talkTopic.decisionNeeded, true),
    sql`not exists (select 1 from ${talkDecision} d where d.topic_id = ${talkTopic.id})`,
    access ? areaCondition(access, talkTopic.areaId) : undefined,
    scopeCondition(scope, talkTopic.areaId),
  );
  const [c] = await q.select({ n: sql<number>`count(*)::int` }).from(talkTopic).where(where);
  const items = await q.select({ id: talkTopic.id, title: talkTopic.title }).from(talkTopic).where(where).orderBy(asc(talkTopic.createdAt)).limit(3);
  return { n: Number(c?.n ?? 0), items };
}

/** Audit 0.36 F09: Entscheidungstexte je Thema (für „Verknüpft“ an Notiz und Datei) */
export async function decisionTexts(q: Q, topicIds: string[]): Promise<Map<string, string>> {
  const latest = await latestDecisions(q, topicIds);
  return new Map([...latest].map(([k, v]) => [k, v.text.slice(0, 200)]));
}

/**
 * Briefing AF24: Ergebnis eines Themas festhalten, ändern (neue Zeile) oder zurücknehmen (`clear`). Darf die
 * Projektleitung und wer das Thema angelegt hat – nie Gäste (keine zusätzlichen Verwaltungsrechte über die Oberfläche).
 * Mit `postId` wird der Text der Antwort als Stand gespeichert. Jede Änderung steht im Verlauf und in der Aktivität.
 */
export async function setResult(ctx: ProjectCtx & { role: string }, topicId: string, input: { opId: string; text?: string; postId?: string | null }, clear = false) {
  const { opId, ...request } = input;
  return runOperation<TopicDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: clear ? 'talk.topic.result.clear' : 'talk.topic.result', request: { topicId, ...request } }, 200, async (tx) => {
    const row = await lockTopic(tx, ctx.projectId, topicId);
    if (!ctxSees(ctx,row.areaId)) throw notFound();
    if (ctx.role === 'guest' || (ctx.role !== 'lead' && row.authorId !== ctx.actor.id)) throw forbidden('Das Ergebnis halten die Projektleitung und wer das Thema angelegt hat fest.');
    let text = (input.text ?? '').trim();
    let postId: string | null = null;
    if (!clear && input.postId) {
      const [p] = await tx.select().from(talkPost).where(and(eq(talkPost.id, input.postId), eq(talkPost.topicId, topicId), isNull(talkPost.deletedAt)));
      if (!p) throw notFound('Diese Antwort gibt es nicht (mehr).');
      postId = p.id;
      if (!text) text = p.body.slice(0, 5000);
    }
    if (!clear && !text) throw unprocessable('Ergebnis ohne Text.', { text: ['leer'] });
    await tx.insert(talkResult).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, topicId, text: clear ? '' : text, postId, cleared: clear, setBy: ctx.actor.id });
    const now = new Date();
    await tx.update(talkTopic).set({ version: row.version + 1, lastActivityAt: now, lastAuthorId: ctx.actor.id }).where(eq(talkTopic.id, topicId));
    const dto = await topicDtoTx(tx, topicId);
    await emitTopic(tx, ctx, opId, dto, { action: clear ? 'topic-result-cleared' : 'topic-result', name: row.title, text: clear ? undefined : text.slice(0, 200) });
    await touchActivity(tx, ctx.projectId);
    return dto;
  });
}

/* ---------- ADR 0327: answers of the AI assistant ---------- */

/** Stores an answer of the AI assistant in the project chat or under a topic (no author) */
export async function insertBotAnswer(a: { kind: 'message' | 'post'; workspaceId: string; projectId: string; topicId?: string | null; askedBy: string; questionId: string; body: string; sources: AssistantSourceDto[]; actions?: AiActionDto[] }) {
  const id = randomUUID(), opId = `ki-${id}`, body = a.body.slice(0, 10000), now = new Date();
  const base = { id, workspaceId: a.workspaceId, projectId: a.projectId, body, mentions: [], authorId: null, bot: 'assistant' as const, sources: a.sources, actions: a.actions ?? [], askedBy: a.askedBy, questionId: a.questionId, createdAt: now };
  await db.transaction(async (tx) => {
    if (a.kind === 'message') {
      await tx.insert(talkMessage).values(base);
      const dto = await messageDtoTx(tx, id);
      await emitEvent(tx, { scope: scopeOf(a.projectId), workspaceId: a.workspaceId, type: 'talk.message.changed', actorId: null, opId, entityId: id, payload: dto, area: null });
    } else {
      const topic = await lockTopic(tx, a.projectId, a.topicId!);
      await tx.insert(talkPost).values({ ...base, topicId: topic.id });
      await tx.update(talkTopic).set({ replyCount: topic.replyCount + 1, lastActivityAt: now }).where(eq(talkTopic.id, topic.id));
      const dto = await postDtoTx(tx, id);
      await emitEvent(tx, { scope: scopeOf(a.projectId), workspaceId: a.workspaceId, type: 'talk.post.changed', actorId: null, opId, entityId: id, payload: dto, area: topic.areaId });
      const tdto = await topicDtoTx(tx, topic.id);
      await emitEvent(tx, { scope: scopeOf(a.projectId), workspaceId: a.workspaceId, type: 'talk.topic.changed', actorId: null, opId, entityId: topic.id, payload: tdto, meta: null, area: tdto.areaId });
    }
    await touchActivity(tx, a.projectId);
  });
}

/** ADR 0328: a suggestion of the AI under a chat message or topic reply was taken over or dismissed */
export async function settleTalkAction(ctx: Ctx, kind: 'message' | 'post', id: string, actionId: string, input: { opId: string; state: 'done' | 'dismissed'; result?: { kind: string; id: string; title: string }[] }) {
  if (ctx.role === 'guest') throw forbidden();
  const { opId, ...request } = input;
  const table = kind === 'message' ? talkMessage : talkPost;
  return runOperation<PostDto | ChatMessageDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'talk.action', request: { kind, id, actionId, ...request } }, 200, async (tx) => {
    const [row] = await tx.select().from(table).where(and(eq(table.projectId, ctx.projectId), eq(table.id, id), isNull(table.deletedAt))).for('update');
    const action = row?.bot ? row.actions?.find((a) => a.id === actionId) : undefined;
    if (!row || !action) throw notFound('Diesen Vorschlag gibt es nicht mehr.');
    if (action.state !== 'open') throw unprocessable(action.state === 'done' ? 'Dieser Vorschlag wurde schon übernommen.' : 'Dieser Vorschlag wurde verworfen.');
    const actions = row.actions!.map((a) => (a.id === actionId ? { ...a, state: input.state, by: ctx.actor.id, at: new Date().toISOString(), ...(input.result ? { result: input.result } : {}) } : a));
    await tx.update(table).set({ actions, version: row.version + 1 }).where(eq(table.id, id));
    if (kind === 'message') {
      const dto = await messageDtoTx(tx, id);
      await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.message.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: null });
      return dto;
    }
    const dto = await postDtoTx(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'talk.post.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: await topicArea(tx, dto.topicId) });
    return dto;
  });
}
