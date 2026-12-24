import { createHash } from 'node:crypto';
import { z } from 'zod';
import { SEARCH_KINDS, type FullSearchQuery, type FullSearchResult } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, notFound } from '../../app/errors.js';
import { searchContext } from './policy.js';
import * as repo from './repository.js';

const cursorSchema = z.object({ fingerprint: z.string(), mode: z.enum(['contents', 'activities']), at: z.iso.datetime().optional(), kind: z.enum(SEARCH_KINDS).optional(), id: z.uuid().optional(), seq: z.number().int().nonnegative().safe().optional() });
const encode = (value: z.infer<typeof cursorSchema>) => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function fullSearch(actor: SessionUser, query: FullSearchQuery): Promise<FullSearchResult> {
  const { cursor, limit, ...filters } = query;
  const fingerprint = createHash('sha256').update(JSON.stringify([actor.id, filters])).digest('hex');
  let after: z.infer<typeof cursorSchema> | undefined;
  if (cursor) {
    try { after = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); }
    catch { throw badRequest('Ungültiger Suchcursor.'); }
    if (after.fingerprint !== fingerprint || after.mode !== query.mode || (query.mode === 'contents' ? !after.at || !after.id || !after.kind : after.seq === undefined)) throw badRequest('Ungültiger Suchcursor.');
  }
  const ctx = await searchContext(actor, query);
  if (query.mode === 'contents') {
    const rows = await repo.contentRows(ctx, query, after?.at ? { at: after.at, id: after.id!, kind: after.kind! } : undefined);
    const items = rows.slice(0, limit), last = items.at(-1);
    return { mode: 'contents', items, next: rows.length > limit && last ? encode({ fingerprint, mode: 'contents', at: last.at, id: last.id, kind: last.kind }) : null };
  }
  const rows = await repo.activityRows(ctx, query, after?.seq), page = rows.slice(0, limit), last = page.at(-1);
  const ids = [...new Set(page.flatMap(r => [r.entityId, r.meta.taskId].filter((id): id is string => !!id && /^[0-9a-f-]{36}$/.test(id))))];
  const targets = ids.length ? await repo.contentRows(ctx, { mode: 'contents', q: '', relation: 'responsible', dateField: 'updated', state: 'all', limit: 100 }, undefined, ids) : [];
  return { mode: 'activities', items: page.map(r => ({ ...r, target: targets.find(t => t.projectId === r.projectId && (r.meta.taskId ? t.kind === 'task' && t.id === r.meta.taskId : t.kind === r.kind && t.id === r.entityId)) ?? null })), next: rows.length > limit && last ? encode({ fingerprint, mode: 'activities', seq: last.seq }) : null };
}

export async function searchOptions(actor: SessionUser, query: FullSearchQuery) {
  return repo.filterOptions(await searchContext(actor, query));
}

/** Resolve current location independently of stale URLs and remembered filters. */
export async function contentLocation(actor: SessionUser, query: FullSearchQuery, id: string) {
  const rows = await repo.contentRows(await searchContext(actor, query), query, undefined, [id]);
  const item = rows.find(r => r.id === id);
  if (!item) throw notFound();
  return item;
}
