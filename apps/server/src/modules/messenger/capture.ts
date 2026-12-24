import { and, eq, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { messengerCaptureInput } from '@werft/contracts';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { forbidden, notFound } from '../../app/errors.js';
import { stageOf } from '../access/service.js';
import { insertTask } from '../tasks/service.js';
import { create as createJournal } from '../journal/service.js';
import type { JournalCtx } from '../journal/policy.js';
import { conversationAccess } from './policy.js';
import { messageWhere } from './repository.js';

/** Bewusste Textkopie nach Zielprüfung. Keine Teilnehmer, privaten Dateien oder Historien automatisch veröffentlichen. */
export async function capture(ctx: JournalCtx, cid: string, mid: string, input: z.infer<typeof messengerCaptureInput>) {
  const { c } = await conversationAccess(ctx.actor, cid);
  if (ctx.workspaceId !== c.workspaceId) throw notFound();
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden();
  const [message] = await db.select({ id: schema.messengerMessage.id }).from(schema.messengerMessage).where(and(messageWhere(c.workspaceId, cid), eq(schema.messengerMessage.id, mid), isNull(schema.messengerMessage.deletedAt)));
  if (!message) throw notFound();
  if (input.kind === 'journal') {
    const r = await createJournal(ctx, { opId: input.opId, id: input.id, title: input.title, body: input.body, bodyDoc: null, attachmentIds: [], areaId: input.areaId, kind: 'update', occurredOn: input.occurredOn, internal: false });
    return { ...r, body: { path: `/p/${ctx.projectId}/journal?eintrag=${r.body.id}` } };
  }
  return runOperation({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'messenger.capture.task', request: { cid, mid, ...input } }, 201, async tx => {
    await conversationAccess(ctx.actor, cid, tx);
    const task = await insertTask(tx, ctx, input.opId, { origin: 'content', title: input.title, listId: input.listId, description: input.body });
    return { path: `/p/${ctx.projectId}?aufgabe=${task.id}` };
  });
}
