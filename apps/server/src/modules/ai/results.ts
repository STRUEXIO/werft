/*
 * ADR 0329: results of AI helpers kept for 30 days, so a later note in the AI journal is built from what the server
 * produced (and from current data) – never from text the browser sends.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, lt } from 'drizzle-orm';
import { notFound } from '../../app/errors.js';
import { db, schema as s } from '../../platform/db/index.js';
import type { AiCtx } from './service.js';

export type ResultKind = (typeof s.aiResult.$inferSelect)['kind'];
type Row = typeof s.aiResult.$inferSelect;
export type NoteBuilder = (ctx: AiCtx, row: Row, lang: 'de' | 'en', extra: Record<string, unknown>) => Promise<boolean>;
const builders = new Map<ResultKind, NoteBuilder>();

export function registerNote(kind: ResultKind, build: NoteBuilder) {
  builders.set(kind, build);
}

export async function storeResult(ctx: AiCtx, kind: ResultKind, data: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await db.insert(s.aiResult).values({ id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, kind, createdBy: ctx.actor.id, data });
  return id;
}

/** Notes a result in the AI journal (once, only by the person who asked for it) */
export async function journalResult(ctx: AiCtx, id: string, lang: 'de' | 'en', extra: Record<string, unknown> = {}): Promise<{ written: boolean }> {
  const [row] = await db.select().from(s.aiResult).where(and(eq(s.aiResult.id, id), eq(s.aiResult.projectId, ctx.projectId)));
  if (!row || row.createdBy !== ctx.actor.id) throw notFound();
  if (row.journaledAt) return { written: false };
  const build = builders.get(row.kind);
  if (!build) return { written: false };
  const [claimed] = await db.update(s.aiResult).set({ journaledAt: new Date() }).where(and(eq(s.aiResult.id, id), isNull(s.aiResult.journaledAt))).returning({ id: s.aiResult.id });
  if (!claimed) return { written: false };
  const written = await build(ctx, row, lang, extra);
  if (!written) await db.update(s.aiResult).set({ journaledAt: null }).where(eq(s.aiResult.id, id));
  return { written };
}

export async function purgeResults() {
  await db.delete(s.aiResult).where(lt(s.aiResult.createdAt, new Date(Date.now() - 30 * 86_400_000)));
  // ADR 0336: text read from attached files only for one day
  await db.delete(s.aiResult).where(and(eq(s.aiResult.kind, 'material'), lt(s.aiResult.createdAt, new Date(Date.now() - 86_400_000))));
}
