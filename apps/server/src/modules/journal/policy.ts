import { forbidden, notFound } from '../../app/errors.js';
import { ctxSees, stageOf, type Access } from '../access/service.js';
import type { ProjectCtx } from '../tasks/service.js';
export type JournalCtx = ProjectCtx & { role: string; access: Access };
export function canWrite(ctx: JournalCtx, authorId?: string | null) {
  if (ctx.role === 'guest' || stageOf(ctx.access) !== 'edit') throw forbidden();
  if (authorId !== undefined && authorId !== ctx.actor.id && ctx.role !== 'lead') throw forbidden('Nur die verfassende Person oder die Projektleitung kann diesen Eintrag ändern.');
}
export function canSee(ctx: JournalCtx, areaId: string | null) { if (!ctxSees(ctx, areaId)) throw notFound(); }
