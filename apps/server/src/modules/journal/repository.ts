import { journalLinks } from '../links/service.js';
import { seesPeople } from '../people/service.js';
import { and, desc, eq, isNull, isNotNull, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { badRequest } from '../../app/errors.js';
import { areaScope, scopeCondition } from '../areas/service.js';
import { JOURNAL_KINDS } from '@werft/contracts';
import type { JournalEntryDto } from '@werft/contracts';
import { db, type Tx } from '../../platform/db/index.js';
import { areaCondition } from '../access/service.js';
import { attachmentsFor } from '../talk/attachments.js';
import { journalEntry as j } from './schema.js';
import { originCondition, validOrigin } from './origin.js';
import type { JournalCtx } from './policy.js';
export type Row = typeof j.$inferSelect;
export const where = (ctx: JournalCtx, id?: string) => and(eq(j.workspaceId, ctx.workspaceId), eq(j.projectId, ctx.projectId), id ? eq(j.id, id) : undefined);
export async function dto(q: Tx | typeof db, rows: Row[]): Promise<JournalEntryDto[]> {
  const files = rows.length ? await attachmentsFor(q, rows[0]!.workspaceId, rows.map(r => r.id)) : new Map();
  return rows.map(({ workspaceId: _, archivedAt, createdAt, updatedAt, ...r }) => ({ ...r, archived: !!archivedAt, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(), attachments: files.get(r.id) ?? [] }));
}
export type JournalFilters = { area?: string; kind?: string; q?: string; after?: string; from?: string; until?: string; author?: string; internal?: string; origin?: string };
export function validateFilters(opts: JournalFilters) {
  for (const day of [opts.from, opts.until]) if (day && !z.iso.date().safeParse(day).success) throw badRequest('Bitte ein gültiges Datum angeben.');
  if (opts.from && opts.until && opts.from > opts.until) throw badRequest('Das Enddatum liegt vor dem Anfangsdatum.');
  if (opts.kind && !(JOURNAL_KINDS as readonly string[]).includes(opts.kind)) throw badRequest('Unbekannte Art des Eintrags.');
  validOrigin(opts.origin);
}
export async function list(ctx: JournalCtx, archived: boolean, opts: JournalFilters = {}) {
  validateFilters(opts);
  let cursor: { day: string; at: string; id: string } | undefined;
  if (opts.after) {
    try { cursor = z.object({ day: z.iso.date(), at: z.iso.datetime(), id: z.uuid() }).parse(JSON.parse(Buffer.from(opts.after, 'base64url').toString('utf8'))); }
    catch { throw badRequest('Ungültiger Journal-Cursor.'); }
  }
  const scope = await areaScope(db, ctx.projectId, opts.area);
  const pattern = `%${(opts.q ?? '').trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
  // JS-Dates tragen Millisekunden: dieselbe Genauigkeit beim Sortieren und im Cursor, damit kein Eintrag entfällt.
  const at = sql`date_trunc('milliseconds', ${j.createdAt})`;
  const rows = await db.select().from(j).where(and(where(ctx), areaCondition(ctx.access, j.areaId), scopeCondition(scope, j.areaId), archived ? isNotNull(j.archivedAt) : isNull(j.archivedAt), opts.kind ? eq(j.kind, opts.kind as Row['kind']) : undefined, opts.from ? sql`${j.occurredOn} >= ${opts.from}::date` : undefined, opts.until ? sql`${j.occurredOn} <= ${opts.until}::date` : undefined, opts.author ? eq(j.authorId, opts.author) : undefined, opts.internal === '1' ? eq(j.internal, true) : opts.internal === '0' ? eq(j.internal, false) : undefined, originCondition(opts.origin), opts.q ? or(ilike(j.title, pattern), ilike(j.body, pattern)) : undefined, cursor ? sql`(${j.occurredOn}, ${at}, ${j.id}) < (${cursor.day}::date, ${cursor.at}::timestamptz, ${cursor.id}::uuid)` : undefined)).orderBy(desc(j.occurredOn), desc(at), desc(j.id)).limit(51);
  const more = rows.length > 50, page = rows.slice(0, 50), last = page.at(-1);
  const links = await journalLinks(db, ctx, page.map(x => x.id), await seesPeople(db, ctx));
  return { items: (await dto(db, page)).map(x => ({ ...x, links: links.get(x.id) ?? [] })), next: more && last ? Buffer.from(JSON.stringify({ day: last.occurredOn, at: last.createdAt.toISOString(), id: last.id })).toString('base64url') : null };
}
export async function get(q: Tx | typeof db, ctx: JournalCtx, id: string, lock = false) {
  const query = q.select().from(j).where(where(ctx, id));
  return (await (lock ? query.for('update') : query))[0];
}
