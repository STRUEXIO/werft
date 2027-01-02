import { scanEnabled, scanPdf } from './ocr.js';
import { TEXT_FILE_MAX_BYTES, textFileFormat } from '@werft/contracts';
import { and, eq, gt, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { db } from '../../platform/db/index.js';
import { documentLimit, documentText } from './documentText.js';
import { open } from '../../platform/files.js';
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
  await db.execute(sql`delete from file_search_text where version_id in (
    select x.version_id from file_search_text x join file_version v on v.id=x.version_id
    join file f on f.id=v.file_id where x.format <> 'plain' and
      (f.deleted_at is not null or f.current_version_id is distinct from x.version_id
       or right(lower(f.name), length(x.format)+1) <> '.' || x.format) limit 100)`);
  const format = sql`case when lower(${file.name}) like '%.pdf' then 'pdf'
    when lower(${file.name}) like '%.docx' then 'docx'
    when lower(${file.name}) like '%.xlsx' then 'xlsx'
    when lower(${file.name}) like '%.pptx' then 'pptx' else 'plain' end`;
  const pending = (range?: SQL) => db.select({ id: v.id, name: file.name, size: v.size, mime: v.mime, key: v.storageKey })
    .from(file).innerJoin(v, and(eq(file.currentVersionId, v.id), eq(v.fileId, file.id)))
    .where(and(isNull(file.deletedAt), isNull(v.remote), isNull(v.linkUrl),
      sql`(lower(${file.name}) ~ '[.](pdf|docx|xlsx|pptx)$' or
        (lower(${file.name}) ~ '[.](txt|md)$' and ${v.size} <= ${TEXT_FILE_MAX_BYTES}))`,
      sql`not exists (select 1 from file_search_text x where x.version_id = ${v.id} and x.format = ${format}
        and (x.status <> 'unavailable' or x.checked_at > now() - interval '1 hour'))`,
      range))
    .orderBy(v.id);
  const rows = await pending(cursor ? gt(v.id, cursor) : undefined).limit(10);
  // New UUIDs can sort before the cursor. Fill unused slots in this tick,
  // without retrying a missing blob twice or exceeding the batch limit.
  if (cursor && rows.length < 10) rows.push(...await pending(lte(v.id, cursor)).limit(10 - rows.length));
  for (const row of rows) {
    cursor = row.id;
    const suffix = row.name.toLowerCase().split('.').pop();
    const kind = suffix === 'docx' || suffix === 'xlsx' || suffix === 'pptx' || suffix === 'pdf' ? suffix : 'plain';
    let sheetNames: string[] | undefined;
    let body: string | null = null;
    let status = 'limit';
    if (row.size <= documentLimit) {
      const bytes = await readBounded(row.key).catch(() => null);
      if (!bytes) continue;
      if (kind === 'plain') {
        if (textFileFormat(row.name, row.mime)) body = decodeSearchText(bytes);
        status = body === null ? 'failed' : 'ready';
      } else {
        ({ body, status, sheetNames } = await documentText(bytes, kind));
      }
    }
    await db.execute(sql`insert into file_search_text (version_id, body, format, status, sheet_names)
      select v.id, ${body}::text, ${kind}, ${status}, ${JSON.stringify(sheetNames) ?? null}::jsonb from file_version v join file f on f.id=v.file_id
      where v.id=${row.id} and f.current_version_id=v.id and f.deleted_at is null and f.name=${row.name}
      on conflict (version_id) do update set body=excluded.body, format=excluded.format, status=excluded.status, sheet_names=excluded.sheet_names, checked_at=now()`);
  }
  if (rows.length < 10) cursor = undefined;
  if (scanEnabled()) await indexOneScan();
}

// Run behind the normal batch under its existing cross-process singleton lock.
async function indexOneScan() {
  const [row] = await db.execute(sql`select v.id, v.storage_key as key from file_search_text x
    join file_version v on v.id=x.version_id join file f on f.current_version_id=v.id and f.id=v.file_id
    where x.format='pdf' and (x.status='empty' or
      (x.status='ocr_unavailable' and x.checked_at < now() - interval '1 hour'))
      and f.deleted_at is null and lower(f.name) like '%.pdf'
      and v.remote is null and v.link_url is null and v.size <= ${documentLimit}
    order by x.checked_at, v.id limit 1`);
  if (!row) return;
  const bytes = await readBounded(String(row.key)).catch(() => null);
  const result = bytes ? await scanPdf(bytes) : { status: 'ocr_unavailable', body: null };
  await db.execute(sql`update file_search_text x set body=${result.body}::text, status=${result.status}, checked_at=now()
    from file_version v join file f on f.id=v.file_id and f.current_version_id=v.id
    where x.version_id=v.id and v.id=${row.id} and x.format='pdf'
      and x.status in ('empty','ocr_unavailable') and f.deleted_at is null and lower(f.name) like '%.pdf'
      and v.remote is null and v.link_url is null`);
}

async function readBounded(key: string) {
  const { stream } = await open(key);
  const reader = stream.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    size += value.byteLength;
    if (size > documentLimit) {
      await reader.cancel();
      return null;
    }
    parts.push(Buffer.from(value));
  }
}
