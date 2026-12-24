import { ctxSees } from '../access/service.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { JournalCommentDto } from '@werft/contracts';
import { forbidden, idTaken, notFound } from '../../app/errors.js';
import { db, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { excerptOf, validMentions } from '../comments/service.js';
import { notify } from '../notifications/service.js';
import { touchActivity } from '../projects/repository.js';
import type { ProjectCtx } from '../tasks/service.js';
import { journalComment as jc, journalEntry as j } from './schema.js';
import { kindNames } from './export.js';

/**
 * ADR 0220: Kommentare an Journaleinträgen. Wer den Eintrag sieht, liest sie; schreiben dürfen Mitglieder und Gäste ab
 * „Kommentieren“ (Gast-Regel am Pfad). Hinweise: Erwähnte, sonst wer den Eintrag verfasst oder schon kommentiert hat.
 * Archivierte Einträge nehmen keine Kommentare an. Freigabelinks zeigen keine Kommentare.
 */
const dto = (r: typeof jc.$inferSelect): JournalCommentDto => ({ id: r.id, journalId: r.journalId, authorId: r.authorId, body: r.body, createdAt: r.createdAt.toISOString() });

export async function list(projectId: string, journalId: string): Promise<JournalCommentDto[]> {
  const rows = await db.select().from(jc).where(and(eq(jc.projectId, projectId), eq(jc.journalId, journalId), isNull(jc.deletedAt))).orderBy(asc(jc.createdAt), asc(jc.id));
  return rows.map(dto);
}

async function emit(tx: Tx, ctx: ProjectCtx, opId: string, entry: typeof j.$inferSelect, payload: JournalCommentDto | { id: string; journalId: string; removed: true }, meta?: Record<string, unknown>) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId, type: 'journal.comment.changed', entityId: payload.id, area: entry.areaId, payload, ...(meta ? { meta } : {}) });
}

export async function create(ctx: ProjectCtx, journalId: string, input: { opId: string; id: string; body: string }) {
  const { opId, ...request } = input;
  return runOperation<JournalCommentDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'journal.comment.create', request: { journalId, ...request } }, 201, (tx) => insertJournalComment(tx, ctx, opId, journalId, input));
}

export async function insertJournalComment(tx: Tx, ctx: ProjectCtx, opId: string, journalId: string, input: { id: string; body: string }): Promise<JournalCommentDto> {
  const [entry] = await tx.select().from(j).where(and(eq(j.projectId, ctx.projectId), eq(j.id, journalId))).for('update');
  if (!entry || entry.archivedAt || !ctxSees(ctx,entry.areaId)) throw notFound('Diesen Journaleintrag gibt es nicht mehr.');
  const [taken] = await tx.select({ id: jc.id }).from(jc).where(eq(jc.id, input.id));
  if (taken) throw idTaken();
  const body = input.body.trim().slice(0, 10000);
  const mentions = await validMentions(tx, ctx.projectId, body);
  const [row] = await tx.insert(jc).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, journalId, authorId: ctx.actor.id, body, mentions }).returning();
  const before = await tx.select({ a: jc.authorId }).from(jc).where(and(eq(jc.journalId, journalId), isNull(jc.deletedAt)));
  const others = [...new Set([entry.authorId, ...before.map((b) => b.a)].filter((u): u is string => !!u && u !== ctx.actor.id && !mentions.includes(u)))];
  const detail = { text: await excerptOf(tx, ctx.projectId, body, true), facts: [['Eintrag', `${kindNames[entry.kind] ?? entry.kind} vom ${entry.occurredOn.split('-').reverse().join('.')}`]] as [string, string][] };
  const base = { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, journalId, actorId: ctx.actor.id, title: entry.title, excerpt: await excerptOf(tx, ctx.projectId, body), detail };
  await notify(tx, { ...base, kind: 'mention', userIds: mentions });
  await notify(tx, { ...base, kind: 'comment', userIds: others });
  const result = dto(row!);
  await emit(tx, ctx, opId, entry, result, { action: 'journal-commented', title: entry.title, excerpt: body.slice(0, 120) });
  await touchActivity(tx, ctx.projectId);
  return result;
}

/** Entfernen: eigene Kommentare, die Projektleitung alle */
export async function remove(ctx: ProjectCtx & { role: string }, journalId: string, id: string, opId: string) {
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'journal.comment.remove', request: { journalId, id } }, 200, async (tx) => {
    const [row] = await tx.select().from(jc).where(and(eq(jc.projectId, ctx.projectId), eq(jc.journalId, journalId), eq(jc.id, id))).for('update');
    if (!row || row.deletedAt) throw notFound('Diesen Kommentar gibt es nicht mehr.');
    if (row.authorId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Nur eigene Kommentare oder als Projektleitung.');
    const [entry] = await tx.select().from(j).where(eq(j.id, journalId));
    await tx.update(jc).set({ deletedAt: new Date() }).where(eq(jc.id, id));
    await emit(tx, ctx, opId, entry!, { id, journalId, removed: true });
    return { id };
  });
}
