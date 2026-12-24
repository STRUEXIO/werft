import { excerptOf } from '../comments/service.js';
import { attachmentsFor } from '../talk/attachments.js';
import { kindNames } from './export.js';
import { mentionsIn } from '@werft/domain';
import { notify } from '../notifications/service.js';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createJournalInput, updateJournalInput } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { notFound, idTaken, versionConflict, unprocessable } from '../../app/errors.js';
import { runOperation } from '../../platform/ops.js';
import { emitEvent } from '../../platform/events.js';
import { areaOf, emitAccessChanged, retagEvents } from '../access/service.js';
import { content } from '../talk/attachments.js';
import { checkRef, addLinkTx } from '../links/service.js';
import { journalComment, journalEntry as j } from './schema.js';
import { canWrite, canSee, type JournalCtx } from './policy.js';
import * as repo from './repository.js';

async function checkArea(q: Tx | typeof db, ctx: JournalCtx, id: string | null) {
  canSee(ctx, id);
  if (id && (await areaOf(q, 'area', id))?.projectId !== ctx.projectId) throw notFound();
}
async function changed(tx: Tx, ctx: JournalCtx, opId: string, row: repo.Row) {
  const result = (await repo.dto(tx, [row]))[0]!;
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId, type: 'journal.changed', entityId: row.id, area: row.areaId, payload: result });
  return result;
}
/** ADR 0217: Journaleintrag für die Benachrichtigungs-Mail – Art, Datum, Text (Namen), Anhänge (nur Namen) */
async function journalDetail(tx: Tx, projectId: string, row: repo.Row) {
  const files = ((await attachmentsFor(tx, row.workspaceId, [row.id])).get(row.id) ?? []).map((f) => ({ name: f.name, size: f.size }));
  return { text: await excerptOf(tx, projectId, row.body, true), facts: [['Art', kindNames[row.kind] ?? row.kind], ['Datum', row.occurredOn.split('-').reverse().join('.')]] as [string, string][], files };
}

export async function create(ctx: JournalCtx, input: z.infer<typeof createJournalInput>) {
  canWrite(ctx); await checkArea(db, ctx, input.areaId);
  if (input.source) await checkRef(db as never, ctx, input.source);
  return runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'journal.create', request: { projectId: ctx.projectId, ...input } }, 201, async tx => {
    if (await repo.get(tx, ctx, input.id)) throw idTaken();
    await checkArea(tx, ctx, input.areaId);
    const rich = await content(tx, ctx, 'journal', input.id, input);
    const [row] = await tx.insert(j).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId: input.areaId, title: input.title, kind: input.kind, occurredOn: input.occurredOn, internal: input.internal, authorId: ctx.actor.id, ...rich }).onConflictDoNothing().returning();
    if (!row) throw idTaken();
    if (input.source) {
      const sourceArea = await checkRef(tx, ctx, input.source);
      await addLinkTx(tx, ctx, input.opId, input.source, { kind: 'journal', id: row.id }, [sourceArea.areaId, row.areaId], true);
    }
    await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, journalId: row.id, kind: 'mention', actorId: ctx.actor.id, title: row.title, detail: await journalDetail(tx, ctx.projectId, row), userIds: mentionsIn(row.body) });
    return changed(tx, ctx, input.opId, row);
  });
}
export async function update(ctx: JournalCtx, id: string, input: z.infer<typeof updateJournalInput>) {
  const before = await repo.get(db, ctx, id); if (!before) throw notFound();
  canSee(ctx, before.areaId); canWrite(ctx, before.authorId);
  if (input.areaId !== undefined) await checkArea(db, ctx, input.areaId);
  return runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'journal.update', request: { id, ...input } }, 200, async tx => {
    const old = await repo.get(tx, ctx, id, true); if (!old) throw notFound();
    canSee(ctx, old.areaId); canWrite(ctx, old.authorId);
    if (input.areaId !== undefined) { await checkArea(tx, ctx, input.areaId); if (input.areaId !== old.areaId) await assertPrivateJournal(tx, ctx, old, input.areaId); }
    if (old.version !== input.expectedVersion) throw versionConflict((await repo.dto(tx, [old]))[0]);
    const { opId, expectedVersion, attachmentIds, archived, ...fields } = input;
    const rich = fields.body !== undefined || fields.bodyDoc !== undefined || attachmentIds !== undefined
      ? await content(tx, ctx, 'journal', id, { body: fields.body ?? old.body, bodyDoc: fields.bodyDoc === undefined ? old.bodyDoc : fields.bodyDoc, attachmentIds }) : {};
    const [row] = await tx.update(j).set({ ...fields, ...rich, ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}), version: old.version + 1, updatedAt: new Date() }).where(repo.where(ctx, id)).returning();
    if (row!.areaId !== old.areaId) { const cs = await tx.select({ id: journalComment.id }).from(journalComment).where(eq(journalComment.journalId, id)); await retagEvents(tx, ctx.projectId, [id, ...cs.map((c) => c.id)], row!.areaId); await emitAccessChanged(tx, ctx, opId); }
    const oldMentions = new Set(mentionsIn(old.body));
    if (!row!.archivedAt) await notify(tx, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, taskId: null, journalId: id, kind: 'mention', actorId: ctx.actor.id, title: row!.title, detail: await journalDetail(tx, ctx.projectId, row!), userIds: mentionsIn(row!.body).filter(u => !oldMentions.has(u)) });
    return changed(tx, ctx, opId, row!);
  });
}
/** A private journal entry must not hide another person's entry or comments. */
async function assertPrivateJournal(tx:Tx,ctx:JournalCtx,row:repo.Row,areaId:string|null) {
  if (!areaId) return;
  const {area}=schema;
  const [a]=await tx.select().from(area).where(and(eq(area.projectId,ctx.projectId),eq(area.id,areaId)));
  if(a?.visibility!=='private')return;
  const [other]=await tx.select({id:journalComment.id}).from(journalComment).where(and(eq(journalComment.journalId,row.id),sql`${journalComment.authorId} is distinct from ${a.ownerId}`)).limit(1);
  if(row.authorId!==a.ownerId || other)throw unprocessable('Journaleinträge mit Inhalten anderer können nicht in deinen privaten Bereich.');
}
export async function moveArea(ctx:JournalCtx,id:string,input:{opId:string;expectedVersion:number;sourceAreaId:string|null;areaId:string|null}) {
  const before=await repo.get(db,ctx,id);if(!before)throw notFound();
  canSee(ctx,before.areaId);canWrite(ctx,before.authorId);
  return runOperation<import('@werft/contracts').BusinessAreaMoveResult>({scope:ctx.workspaceId,actorId:ctx.actor.id,opId:input.opId,kind:'journal.area-move',request:{id,...input}},200,async tx=>{
    const old=await repo.get(tx,ctx,id,true);if(!old)throw notFound();
    canSee(ctx,old.areaId);canWrite(ctx,old.authorId);
    if(old.version!==input.expectedVersion)throw versionConflict((await repo.dto(tx,[old]))[0]);
    if(old.areaId!==input.sourceAreaId)throw unprocessable('Das Verschiebeziel hat sich geändert. Bitte wähle es erneut.');
    await checkArea(tx,ctx,input.areaId);
    if(old.areaId!==input.areaId)await assertPrivateJournal(tx,ctx,old,input.areaId);
    const [row]=await tx.update(j).set({areaId:input.areaId,version:old.version+1,updatedAt:new Date()}).where(repo.where(ctx,id)).returning();
    const cs=await tx.select({id:journalComment.id}).from(journalComment).where(eq(journalComment.journalId,id));
    await retagEvents(tx,ctx.projectId,[id,...cs.map(c=>c.id)],input.areaId);
    await changed(tx,ctx,input.opId,row!);await emitAccessChanged(tx,ctx,input.opId);
    return {items:[{id,areaId:input.areaId,version:row!.version}]};
  });
}
export async function reassignArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx.update(j).set({ areaId: to }).where(and(eq(j.projectId, projectId), eq(j.areaId, from)));
}
