import { sql, type SQL } from 'drizzle-orm';
import { JOURNAL_ORIGINS, type JournalOrigin } from '@werft/contracts';
import { badRequest } from '../../app/errors.js';
import { schema } from '../../platform/db/index.js';
import { journalEntry as j } from './schema.js';

/**
 * ADR 0216: Origin of a journal entry = linked content stored as a cause (`content_link.origin`, set to "Retain
 * in the Journal"). Filter about the type of cause; `none` = without origin.
 */
const KINDS: Record<Exclude<JournalOrigin, 'none'>, string[]> = { task: ['task'], comment: ['comment'], page: ['page'], topic: ['topic'], file: ['file', 'folder'], event: ['event'], decision: ['decision', 'approval'] };

export function validOrigin(origin?: string): JournalOrigin | undefined {
  if (!origin) return undefined;
  if (!(JOURNAL_ORIGINS as readonly string[]).includes(origin)) throw badRequest('Unbekannte Herkunft.');
  return origin as JournalOrigin;
}

export function originCondition(origin?: string): SQL | undefined {
  const o = validOrigin(origin);
  if (!o) return undefined;
  const l = schema.contentLink;
  const kinds = o === 'none' ? null : KINDS[o];
  const list = kinds ? sql.join(kinds.map((k) => sql`${k}`), sql`, `) : null;
  const hit = sql`exists (select 1 from ${l} where ${l.workspaceId} = ${j.workspaceId} and ${l.projectId} = ${j.projectId} and ((${l.aKind} = 'journal' and ${l.aId} = ${j.id} and ${l.origin} = 'b'${list ? sql` and ${l.bKind} in (${list})` : sql``}) or (${l.bKind} = 'journal' and ${l.bId} = ${j.id} and ${l.origin} = 'a'${list ? sql` and ${l.aKind} in (${list})` : sql``})))`;
  return o === 'none' ? sql`not ${hit}` : hit;
}
