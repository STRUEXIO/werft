import { TEXT_FILE_MAX_BYTES, textFileFormat } from '@werft/contracts';
import { and, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { db } from '../../platform/db/index.js';
import { readAll } from '../../platform/files.js';
import { file, fileVersion as v } from './schema.js';

export function decodeSearchText(bytes: Buffer): string | null {
  if (bytes.length > TEXT_FILE_MAX_BYTES || bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// A missing blob must not keep later versions out of the next batch.
let cursor: string | undefined;
export async function backfillFileSearch() {
  const rows = await db.select({ id: v.id, name: file.name, mime: v.mime, key: v.storageKey })
    .from(file).innerJoin(v, eq(file.currentVersionId, v.id))
    .where(and(isNull(file.deletedAt), isNull(v.remote), isNull(v.linkUrl),
      lte(v.size, TEXT_FILE_MAX_BYTES), sql`lower(${file.name}) ~ '[.](txt|md)$'`,
      sql`not exists (select 1 from file_search_text where version_id = ${v.id})`,
      cursor ? gt(v.id, cursor) : undefined))
    .orderBy(v.id).limit(10);
  for (const row of rows) {
    cursor = row.id;
    let body = null;
    if (textFileFormat(row.name, row.mime)) {
      const bytes = await readAll(row.key).catch(() => null);
      if (!bytes) continue;
      body = decodeSearchText(bytes);
    }
    await db.execute(sql`insert into file_search_text (version_id, body)
      select id, ${body}::text from file_version where id = ${row.id}
      on conflict do nothing`);
  }
  if (rows.length < 10) cursor = undefined;
}
