import { descriptionImageId, descriptionText, type DescriptionNode } from '@werft/domain';
import { validateDescriptionImages } from '../attachments/service.js';
import { quoteContactName } from '../people/service.js';
import { and, asc, desc, eq, inArray, isNull, lt, or, ilike, sql } from 'drizzle-orm';
import type { CommentDto, CommentPageDto, CommentProtocol, CommentFilter } from '@werft/contracts';
import { mentionsIn } from '@werft/domain';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { follow, followersOf, notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import * as taskRepo from '../tasks/repository.js';
import { areaOfTask, updateTaskTx, type ProjectCtx } from '../tasks/service.js';
import { afterComment } from '../ai/commentMention.js';

const { comment, commentReaction, projectMember } = schema;
type Q = Tx | typeof db;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/** Excerpt for history and notification: mentions as names, one line, short */
export async function excerptOf(q: Q, projectId: string, body: string, full = false): Promise<string> {
  const ids = mentionsIn(body);
  const names = new Map<string, string>();
  if (ids.length) {
    const rows = await q
      .select({ id: schema.user.id, name: schema.user.name })
      .from(schema.user)
      .innerJoin(projectMember, and(eq(projectMember.userId, schema.user.id), eq(projectMember.projectId, projectId)))
      .where(inArray(schema.user.id, ids));
    for (const r of rows) names.set(r.id, r.name);
  }
  const named = body.replace(/<@([A-Za-z0-9_-]{1,100})>/g, (_, id: string) => `@${id === 'ki' ? 'KI' : names.get(id) ?? 'jemand'}`);
  // ADR 0215: full text (stay lines) for quotes in tasks
  if (full) return named.trim();
  const text = named.replace(/\s+/g, ' ').trim();
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
}

const PROTOCOL_KIND: Record<string, string> = { quote: 'Zitat', test: 'Testschritt', insight: 'Erkenntnis', decision: 'Entscheidung', update: 'Statusupdate' };
const TEST_STATUS: Record<string, string> = { pending: 'Noch offen', passed: 'Erfolgreich', failed: 'Fehler gefunden', blocked: 'Nicht durchführbar' };

/**
 * ADR 0217: full content of a comment for the notification mail – text with names, log details (type, source,
 * expectation, observation, verification status) and names of embedded images/receipts.
 */
export async function commentDetail(q: Q, projectId: string, body: string, protocol: CommentProtocol | null, bodyDoc: DescriptionNode | null) {
  const facts: [string, string][] = [];
  const parts: string[] = [await excerptOf(q, projectId, body, true)];
  if (protocol && protocol.kind !== 'comment') facts.push(['Art', PROTOCOL_KIND[protocol.kind] ?? protocol.kind]);
  if (protocol?.kind === 'test') {
    if (protocol.expectation) parts.push(`Erwartetes Ergebnis:\n${await excerptOf(q, projectId, protocol.expectation, true)}`);
    if (protocol.result) parts.push(`Beobachtung:\n${await excerptOf(q, projectId, protocol.result, true)}`);
    facts.push(['Prüfstatus', TEST_STATUS[protocol.status] ?? protocol.status]);
  }
  if (protocol?.kind === 'quote' && protocol.quote) {
    const qd = protocol.quote;
    if (qd.name) facts.push(['Quelle', qd.name]);
    if (qd.occurredOn) facts.push(['Datum', qd.occurredOn.split('-').reverse().join('.')]);
    if (qd.origin) facts.push(['Herkunft', qd.origin]);
    if (qd.note) parts.push(`Eigene Einordnung:\n${await excerptOf(q, projectId, qd.note, true)}`);
  }
  // Embedded images and receipts: only names (the files themselves remain in Werft)
  const ids = new Set<string>(protocol?.quote?.attachmentIds ?? []);
  const walk = (n: DescriptionNode) => { if (n.type === 'image') { const id = descriptionImageId(n.attrs?.src); if (id) ids.add(id); } n.content?.forEach(walk); };
  if (bodyDoc) walk(bodyDoc);
  const files = ids.size ? (await q.select({ name: schema.attachment.name, size: schema.attachment.size }).from(schema.attachment).where(and(eq(schema.attachment.projectId, projectId), inArray(schema.attachment.id, [...ids])))) : [];
  return { text: parts.filter(Boolean).join('\n\n'), facts, files };
}

async function toDtos(q: Q, rows: (typeof comment.$inferSelect)[]): Promise<CommentDto[]> {
  const ids = rows.map((r) => r.id);
  const botIds = rows.filter(r => r.bot).map(r => r.id);
  const run = schema.agentRun;
  const agentReplies = new Set(botIds.length ? (await q.select({ id: run.commentId }).from(run)
    .where(inArray(run.commentId, botIds))).map(r => r.id) : []);
  const reactions = ids.length
    ? await q.select().from(commentReaction).where(inArray(commentReaction.commentId, ids)).orderBy(asc(commentReaction.createdAt))
    : [];
  return rows.map((r) => {
    const byEmoji = new Map<string, string[]>();
    for (const x of reactions) if (x.commentId === r.id) (byEmoji.get(x.emoji) ?? byEmoji.set(x.emoji, []).get(x.emoji)!).push(x.userId);
    return {
      id: r.id,
      projectId: r.projectId,
      taskId: r.taskId,
      authorId: r.authorId,
      body: r.body,
      bodyDoc: r.bodyDoc ?? null,
      protocol: r.protocol ?? null,
      reactions: [...byEmoji].map(([emoji, userIds]) => ({ emoji, userIds })),
      createdAt: r.createdAt.toISOString(),
      editedAt: r.editedAt?.toISOString() ?? null,
      version: r.version,
      ...(agentReplies.has(r.id) ? { agentName: r.body.match(/^(.+) · (?:API|Codex|MCP|Mock)\n/)?.[1] } : {}),
      ...(r.bot ? { bot: r.bot, sources: r.sources ?? [], askedBy: r.askedBy, questionId: r.questionId, actions: r.actions ?? [] } : {}),
    };
  });
}

export async function dtoOfComment(q: Q, id: string): Promise<CommentDto> {
  return dtoOf(q, id);
}
async function dtoOf(q: Q, id: string): Promise<CommentDto> {
  const [row] = await q.select().from(comment).where(eq(comment.id, id));
  return (await toDtos(q, [row!]))[0]!;
}

/** Only project members can be mentioned; others `<@…>` Remaining text without effect */
export async function validMentions(q: Q, projectId: string, body: string): Promise<string[]> {
  const ids = mentionsIn(body);
  if (!ids.length) return [];
  const rows = await q
    .select({ userId: projectMember.userId })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), inArray(projectMember.userId, ids)));
  return rows.map((r) => r.userId);
}

export async function emitTaskCounts(tx: Tx, ctx: Pick<ProjectCtx, 'projectId' | 'workspaceId'> & { actor: { id: string } }, opId: string, taskId: string) {
  const dto = await taskRepo.getTaskDto(tx, ctx.projectId, taskId);
  if (dto) await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'task.changed', actorId: ctx.actor.id, opId, entityId: taskId, payload: dto, area: await areaOfTask(tx, taskId), task: taskId });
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

/** Load the latest comments first, displayed old → new; “load older” via the cursor */
export async function list(projectId: string, taskId: string, opts: { before?: string; limit: number } & CommentFilter): Promise<CommentPageDto> {
  const cur = decode(opts.before);
  const rows = await db
    .select()
    .from(comment)
    .where(
      and(
        eq(comment.projectId, projectId),
        eq(comment.taskId, taskId),
        isNull(comment.deletedAt),
        opts.commentId ? eq(comment.id, opts.commentId) : undefined,
        opts.kind ? sql`coalesce(${comment.protocol}->>'kind', 'comment') = ${opts.kind}` : undefined,
        opts.status ? sql`${comment.protocol}->>'kind' = 'test' and ${comment.protocol}->>'status' = ${opts.status}` : undefined,
        opts.author ? eq(comment.authorId, opts.author) : undefined,
        opts.search ? ilike(sql`concat_ws(' ', ${comment.body}, ${comment.protocol}->>'expectation', ${comment.protocol}->>'result', ${comment.protocol}->'quote'->>'name', ${comment.protocol}->'quote'->>'origin', ${comment.protocol}->'quote'->>'note')`, '%' + opts.search.replace(/[\\%_]/g, ch => '\\' + ch) + '%') : undefined,
        cur ? or(lt(comment.createdAt, new Date(cur.t)), and(eq(comment.createdAt, new Date(cur.t)), lt(comment.id, cur.i))) : undefined,
      ),
    )
    .orderBy(desc(comment.createdAt), desc(comment.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const oldest = page.at(-1);
  return {
    items: (await toDtos(db, page)).reverse(),
    before: rows.length > opts.limit && oldest ? encode({ t: oldest.createdAt.toISOString(), i: oldest.id }) : null,
  };
}

async function prepareProtocol(tx: Tx, ctx: ProjectCtx & { role: string }, taskId: string, protocol?: CommentProtocol | null, previous?: CommentProtocol | null) {
  if (!protocol) return protocol;
  await validateDescriptionImages(tx, ctx, taskId, protocol.expectationDoc ?? null);
  await validateDescriptionImages(tx, ctx, taskId, protocol.resultDoc ?? null);
  let quote = protocol.quote;
  if (quote) {
    await validateDescriptionImages(tx, ctx, taskId, quote.noteDoc ?? null);
    // Unchanged sources are retained as a historical status, even after contact deletion/renaming.
    const name = quote.contactId && (quote.contactId !== previous?.quote?.contactId || quote.name !== previous.quote.name)
      ? await quoteContactName(tx, ctx, quote.contactId) : quote.name;
    const ids = [...new Set(quote.attachmentIds)];
    const added = ids.filter(id => !previous?.quote?.attachmentIds.includes(id));
    if (added.length) {
      const files = await tx.select({ id: schema.attachment.id }).from(schema.attachment).where(and(eq(schema.attachment.workspaceId, ctx.workspaceId), eq(schema.attachment.taskId, taskId), inArray(schema.attachment.id, added), isNull(schema.attachment.deletedAt)));
      if (files.length !== added.length) throw unprocessable('Ein Beleg gehört nicht zu dieser Aufgabe oder wurde entfernt.');
    }
    quote = { ...quote, name, attachmentIds: ids, note: quote.noteDoc ? descriptionText(quote.noteDoc).trim() : quote.note };
  }
  // Always derive clear text from the document under review: search, references and exports remain consistent.
  return { ...protocol,
    expectation: protocol.expectationDoc ? descriptionText(protocol.expectationDoc).trim() : protocol.expectation,
    result: protocol.resultDoc ? descriptionText(protocol.resultDoc).trim() : protocol.result,
    ...(quote ? { quote } : {}),
  };
}

/**
 * Comment: Author and Mentioned follow the task; Mentioned get “Mentioned”, all other following “New Comment” –
 * no one doubles, never the writing person himself.
 */
export async function create(ctx: ProjectCtx & { role: string }, taskId: string, input: { opId: string; body: string; bodyDoc?: DescriptionNode | null; protocol?: CommentProtocol }) {
  const { opId, ...request } = input;
  const r = await runOperation<CommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.create', request: { taskId, ...request } }, 201, (tx) => insertComment(tx, ctx, opId, taskId, input));
  // ADR 0324: „@KI“ – the assistant answers with its own comment in the background (once per question)
  if (r.status === 201) afterComment(ctx.actor, ctx.projectId, r.body.id, r.body.body);
  return r;
}

export async function commentAndComplete(ctx: ProjectCtx & { role: string }, taskId: string,
  input: Parameters<typeof create>[2] & { expectedVersion: number }) {
  const { opId, expectedVersion, ...content } = input;
  const r = await runOperation({
    scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.complete',
    request: { taskId, expectedVersion, ...content },
  }, 201, async tx => {
    // The task writer checks the version and emits the final counts in the same transaction.
    const comment = await insertComment(tx, ctx, opId, taskId, content, { completing: true });
    const task = await updateTaskTx(tx, ctx, taskId, { expectedVersion, patch: { completed: true } }, opId);
    return { comment, task };
  });
  if (!r.replayed) afterComment(ctx.actor, ctx.projectId, r.body.comment.id, r.body.comment.body);
  return r;
}

/** Create a comment within an ongoing operation (also for “task from comment” with response, ADR 0215). */
export async function insertComment(tx: Tx, ctx: ProjectCtx & { role: string }, opId: string, taskId: string, input: { body: string; bodyDoc?: DescriptionNode | null; protocol?: CommentProtocol }, options?: { completing: boolean }): Promise<CommentDto> {
    const t = await taskRepo.getTaskRow(tx, ctx.projectId, taskId, true);
    if (!t) throw notFound('Diese Aufgabe gibt es nicht mehr.');
    if (options?.completing && t.completedAt) throw unprocessable('Die Aufgabe ist bereits erledigt.');
    await validateDescriptionImages(tx, ctx, taskId, input.bodyDoc ?? null);
    const body = input.bodyDoc ? descriptionText(input.bodyDoc).trim() : input.body;
    const protocol = await prepareProtocol(tx, ctx, taskId, input.protocol);
    const mentions = await validMentions(tx, ctx.projectId, protocol?.kind === 'quote' ? protocol.quote?.note ?? '' : [body, protocol?.expectation, protocol?.result].filter(Boolean).join("\n"));
    const [row] = await tx
      .insert(comment)
      .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, authorId: ctx.actor.id, body, bodyDoc: input.bodyDoc ?? null, protocol: protocol ?? null, mentions })
      .returning();
    const followers = await followersOf(tx, taskId);
    await follow(tx, ctx.projectId, taskId, [ctx.actor.id, ...mentions]);
    const excerpt = await excerptOf(tx, ctx.projectId, body);
    const detail = await commentDetail(tx, ctx.projectId, body, protocol ?? null, input.bodyDoc ?? null);
    const base = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId, actorId: ctx.actor.id, title: t.title, excerpt, detail };
    await notify(tx, { ...base, kind: 'mention', userIds: mentions });
    await notify(tx, { ...base, kind: 'comment', userIds: followers.filter((u) => !mentions.includes(u)) });
    const dto = (await toDtos(tx, [row!]))[0]!;
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: 'comment.changed',
      actorId: ctx.actor.id,
      opId,
      entityId: dto.id,
      payload: dto,
      meta: { action: 'commented', taskId, title: t.title, excerpt },
      area: await areaOfTask(tx, taskId), task: taskId,
    });
    if (!options?.completing) await emitTaskCounts(tx, ctx, opId, taskId);
    await touchActivity(tx, ctx.projectId);
    return dto;
}

async function lockOwn(tx: Tx, ctx: ProjectCtx & { role: string }, id: string, allowLead: boolean) {
  const [row] = await tx.select().from(comment).where(and(eq(comment.projectId, ctx.projectId), eq(comment.id, id))).for('update');
  if (!row) throw notFound('Diesen Kommentar gibt es nicht mehr.');
  // ADR 0324: a KI answer may be removed by the person who asked (and the lead)
  if (row.authorId !== ctx.actor.id && !(allowLead && (ctx.role === 'lead' || (row.bot && row.askedBy === ctx.actor.id)))) throw forbidden(allowLead ? 'Nur eigene Kommentare oder als Projektleitung.' : 'Nur eigene Kommentare lassen sich bearbeiten.');
  return row;
}

/** Edit: only the author; newly mentioned are notified */
export async function update(ctx: ProjectCtx & { role: string }, id: string, input: { opId: string; expectedVersion: number; body: string; bodyDoc?: DescriptionNode | null; protocol?: CommentProtocol }) {
  const { opId, ...request } = input;
  return runOperation<CommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockOwn(tx, ctx, id, false);
    if (row.deletedAt) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, id));
    await validateDescriptionImages(tx, ctx, row.taskId, input.bodyDoc ?? null);
    const body = input.bodyDoc ? descriptionText(input.bodyDoc).trim() : input.body;
    const protocol = input.protocol ? await prepareProtocol(tx, ctx, row.taskId, input.protocol, row.protocol) : row.protocol;
    const mentions = await validMentions(tx, ctx.projectId, protocol?.kind === 'quote' ? protocol.quote?.note ?? '' : [body, protocol?.expectation, protocol?.result].filter(Boolean).join("\n"));
    await tx.update(comment).set({ body, bodyDoc: input.bodyDoc ?? null, ...(input.protocol ? { protocol } : {}), mentions, version: row.version + 1, editedAt: new Date() }).where(eq(comment.id, id));
    const added = mentions.filter((m) => !row.mentions.includes(m));
    if (added.length) {
      const t = await taskRepo.getTaskRow(tx, ctx.projectId, row.taskId);
      await follow(tx, ctx.projectId, row.taskId, added);
      await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: row.taskId, actorId: ctx.actor.id, title: t?.title ?? '', excerpt: await excerptOf(tx, ctx.projectId, body), detail: await commentDetail(tx, ctx.projectId, body, protocol ?? null, input.bodyDoc ?? null), kind: 'mention', userIds: added });
    }
    const dto = await dtoOf(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'comment.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: await areaOfTask(tx, row.taskId), task: row.taskId });
    return dto;
  });
}

/** Delete = hide (author or director), “undo” restores */
export async function remove(ctx: ProjectCtx & { role: string }, id: string, opId: string, restore = false) {
  return runOperation<CommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: restore ? 'comment.restore' : 'comment.remove', request: { id } }, 200, async (tx) => {
    const row = await lockOwn(tx, ctx, id, true);
    await tx.update(comment).set({ deletedAt: restore ? null : (row.deletedAt ?? new Date()) }).where(eq(comment.id, id));
    const dto = await dtoOf(tx, id);
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: restore ? 'comment.changed' : 'comment.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: id,
      payload: restore ? dto : { id, taskId: row.taskId },
      area: await areaOfTask(tx, row.taskId), task: row.taskId,
    });
    await emitTaskCounts(tx, ctx, opId, row.taskId);
    return dto;
  });
}

/** Reaction Set or Remove (Delta – Parallel Reactions of Different Persons Do Not Override) */
export async function react(ctx: ProjectCtx, id: string, input: { opId: string; emoji: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<CommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.react', request: { id, ...request } }, 200, async (tx) => {
    const [row] = await tx.select().from(comment).where(and(eq(comment.projectId, ctx.projectId), eq(comment.id, id), isNull(comment.deletedAt)));
    if (!row) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    if (input.on) await tx.insert(commentReaction).values({ commentId: id, userId: ctx.actor.id, emoji: input.emoji }).onConflictDoNothing();
    else await tx.delete(commentReaction).where(and(eq(commentReaction.commentId, id), eq(commentReaction.userId, ctx.actor.id), eq(commentReaction.emoji, input.emoji)));
    const dto = await dtoOf(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'comment.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: await areaOfTask(tx, row.taskId), task: row.taskId });
    return dto;
  });
}

/**
 * ADR 0325: mark a suggestion of the AI as taken over (with what was created) or dismissed. Taking over happens through
 * the normal endpoints with the person's own rights; this only records the outcome. Not for guests; once per suggestion.
 */
export async function settleAction(ctx: ProjectCtx & { role: string }, id: string, actionId: string, input: { opId: string; state: 'done' | 'dismissed'; result?: { kind: string; id: string; title: string }[] }) {
  if (ctx.role === 'guest') throw forbidden();
  const { opId, ...request } = input;
  return runOperation<CommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'comment.action', request: { id, actionId, ...request } }, 200, async (tx) => {
    const [row] = await tx.select().from(comment).where(and(eq(comment.projectId, ctx.projectId), eq(comment.id, id), isNull(comment.deletedAt))).for('update');
    const action = row?.bot ? row.actions?.find((a) => a.id === actionId) : undefined;
    if (!row || !action) throw notFound('Diesen Vorschlag gibt es nicht mehr.');
    if (action.state !== 'open') throw unprocessable(action.state === 'done' ? 'Dieser Vorschlag wurde schon übernommen.' : 'Dieser Vorschlag wurde verworfen.');
    const actions = row.actions!.map((a) => (a.id === actionId ? { ...a, state: input.state, by: ctx.actor.id, at: new Date().toISOString(), ...(input.result ? { result: input.result } : {}) } : a));
    await tx.update(comment).set({ actions, version: row.version + 1 }).where(eq(comment.id, id));
    const dto = await dtoOf(tx, id);
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'comment.changed', actorId: ctx.actor.id, opId, entityId: id, payload: dto, area: await areaOfTask(tx, row.taskId), task: row.taskId });
    return dto;
  });
}
