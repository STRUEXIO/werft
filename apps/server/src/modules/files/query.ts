import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { FILE_TYPE_GROUPS, type FileQueryInput, type FileQueryResultDto, type FileTypeGroup } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { areaCondition, type Access } from '../access/service.js';
import { fileDtos, folders as visibleFolders } from './repository.js';

/**
 * 0.149 (ADR 0151): Ablage sortieren, suchen und eingrenzen. Der Server filtert und sortiert vor dem Seitenschnitt;
 * jede Sortierung hat beide Richtungen und den Gleichstandsschlüssel Name (natürlich) → ID. Sichtbarkeit wie überall
 * über den Bereich des Ordners (P15) – die Adresse transportiert nur Filter, nie Rechte.
 */
type Q = Tx | typeof db;
const { file, fileVersion: v, folder, fileComment, fileSeen, approval, fileTag, fileTagLink } = schema;

const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
const natural = sql`${file.name} collate "werft_natural"`;
const ext = sql`lower(substring(${file.name} from '\\.([^.]+)$'))`;
const mime = sql`lower(coalesce(${v.mime}, ''))`;
const like = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const list = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

/** Typgruppe als SQL – aus derselben Tabelle wie `fileTypeGroup` in den Verträgen */
export const typeGroupSql: SQL = (() => {
  const cases = Object.entries(FILE_TYPE_GROUPS).map(([k, g]) => {
    const parts: SQL[] = [];
    for (const p of g.prefixes) parts.push(sql`${mime} like ${p + '%'}`);
    if (g.mimes.length) parts.push(sql`${mime} in (${list(g.mimes)})`);
    if (g.exts.length) parts.push(sql`coalesce(${ext}, '') in (${list(g.exts)})`);
    return sql`when ${sql.join(parts, sql` or `)} then ${k}`;
  });
  return sql`(case ${sql.join(cases, sql` `)} else 'other' end)`;
})();

const latestApproval = sql`(select ${approval.state} from ${approval} where ${approval.targetKind} = 'file' and ${approval.targetId} = ${file.id} and ${approval.state} <> 'withdrawn' order by ${approval.createdAt} desc limit 1)`;
const openComments = sql`exists (select 1 from ${fileComment} where ${fileComment.fileId} = ${file.id} and ${fileComment.parentId} is null and ${fileComment.state} = 'open' and ${fileComment.deletedAt} is null)`;

/** „Für mich neu“ wie `unreadFor` (W08): neue fremde Fassung oder fremde Rückmeldung seit meinem letzten Öffnen */
function unreadSql(viewer: string) {
  const seenAt = sql`(select ${fileSeen.seenAt} from ${fileSeen} where ${fileSeen.fileId} = ${file.id} and ${fileSeen.userId} = ${viewer})`;
  const foreignVersion = sql`${v.uploaderId} is distinct from ${viewer}`;
  return sql`(case when ${seenAt} is null then (${foreignVersion} and ${file.updatedAt} > now() - interval '7 days')
    else ((${foreignVersion} and ${file.updatedAt} > ${seenAt})
      or exists (select 1 from ${fileComment} where ${fileComment.fileId} = ${file.id} and ${fileComment.deletedAt} is null and ${fileComment.authorId} is distinct from ${viewer} and ${fileComment.createdAt} > ${seenAt}))
    end)`;
}

export function validTimeZone(tz: string | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('de', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

const dateCol = (by: FileQueryInput['dateBy']) => (by === 'created' ? sql`${file.createdAt}` : by === 'version' ? sql`${v.createdAt}` : sql`${file.updatedAt}`);

function sortKey(input: FileQueryInput): SQL {
  switch (input.sort) {
    case 'updated':
      return sql`${file.updatedAt}`;
    case 'created':
      return sql`${file.createdAt}`;
    case 'version':
      return sql`${v.createdAt}`;
    case 'size':
      return sql`coalesce(${v.size}, 0)`;
    case 'type':
      return typeGroupSql;
    default:
      return natural;
  }
}

type Omit_ = 'type' | 'uploader' | 'tag' | null;

function conditions(projectId: string, input: FileQueryInput, access: Access | undefined, viewer: string, skip: Omit_): (SQL | undefined)[] {
  const tz = validTimeZone(input.tz);
  const col = dateCol(input.dateBy);
  const q = input.q?.trim();
  return [
    eq(file.projectId, projectId),
    isNull(file.deletedAt),
    access ? areaCondition(access, fileArea) : undefined,
    input.scope === 'folder' ? (input.folder ? eq(file.folderId, input.folder) : isNull(file.folderId)) : undefined,
    // 0.152: Name oder Tag (Tags hängen an sichtbaren Dateien – die Datei-Sichtbarkeit gilt ohnehin)
    q
      ? sql`(${file.name} ilike ${like(q)} or exists (select 1 from ${fileTagLink} join ${fileTag} on ${fileTag.id} = ${fileTagLink.tagId} where ${fileTagLink.fileId} = ${file.id} and ${fileTag.name} ilike ${like(q)}))`
      : undefined,
    skip !== 'tag' && input.tag?.length
      ? input.tagMode === 'all'
        ? sql`(select count(distinct ${fileTagLink.tagId}) from ${fileTagLink} where ${fileTagLink.fileId} = ${file.id} and ${fileTagLink.tagId} in (${list(input.tag)})) = ${input.tag.length}`
        : sql`exists (select 1 from ${fileTagLink} where ${fileTagLink.fileId} = ${file.id} and ${fileTagLink.tagId} in (${list(input.tag)}))`
      : undefined,
    skip !== 'type' && input.type?.length ? sql`${typeGroupSql} in (${list(input.type)})` : undefined,
    input.from ? sql`${col} >= (${input.from}::date)::timestamp at time zone ${tz}` : undefined,
    input.to ? sql`${col} < ((${input.to}::date + 1)::timestamp at time zone ${tz})` : undefined,
    skip !== 'uploader' && input.uploader ? eq(v.uploaderId, input.uploader) : undefined,
    input.open ? openComments : undefined,
    input.approval === 'none' ? sql`${latestApproval} is null` : input.approval ? sql`${latestApproval} = ${input.approval}` : undefined,
    input.new ? unreadSql(viewer) : undefined,
    // ADR 0335: nur Links (Linkliste der Übersicht – gepflegt bleibt alles in der Ablage)
    input.link ? sql`${v.linkUrl} is not null` : undefined,
  ];
}

export async function queryFiles(q: Q, projectId: string, input: FileQueryInput, access: Access | undefined, viewer: string): Promise<FileQueryResultDto> {
  const where = and(...conditions(projectId, input, access, viewer, null));
  const key = sortKey(input);
  const dir = input.dir === 'desc' ? sql`desc` : sql`asc`;
  // NULL (fehlende Fassung) immer ans Ende; Gleichstand: Name natürlich, dann ID – unabhängig von der Richtung
  const order =
    input.sort === 'type' ? [sql`${key} ${dir}`, sql`${ext} ${dir} nulls last`, sql`${natural} asc`, sql`${file.id} asc`] : [sql`${key} ${dir} nulls last`, sql`${natural} asc`, sql`${file.id} asc`];
  const rows = await q
    .select({ file })
    .from(file)
    .leftJoin(v, eq(v.id, file.currentVersionId))
    .where(where)
    .orderBy(...order)
    .limit(input.limit)
    .offset(input.offset);
  const [{ total } = { total: 0 }] = await q
    .select({ total: sql<number>`count(*)::int` })
    .from(file)
    .leftJoin(v, eq(v.id, file.currentVersionId))
    .where(where);
  const groups = await q
    .select({ g: sql<FileTypeGroup>`${typeGroupSql}`, n: sql<number>`count(*)::int` })
    .from(file)
    .leftJoin(v, eq(v.id, file.currentVersionId))
    .where(and(...conditions(projectId, input, access, viewer, 'type')))
    .groupBy(sql`1`);
  const uploaders = await q
    .select({ id: v.uploaderId, n: sql<number>`count(*)::int` })
    .from(file)
    .leftJoin(v, eq(v.id, file.currentVersionId))
    .where(and(...conditions(projectId, input, access, viewer, 'uploader'), sql`${v.uploaderId} is not null`))
    .groupBy(v.uploaderId)
    .orderBy(sql`count(*) desc`, v.uploaderId)
    .limit(50);
  const tagRows = await q
    .select({ id: fileTagLink.tagId, n: sql<number>`count(*)::int` })
    .from(file)
    .leftJoin(v, eq(v.id, file.currentVersionId))
    .innerJoin(fileTagLink, eq(fileTagLink.fileId, file.id))
    .where(and(...conditions(projectId, input, access, viewer, 'tag')))
    .groupBy(fileTagLink.tagId);
  const files = await fileDtos(
    q,
    rows.map((r) => r.file),
    access,
    viewer,
  );
  if (input.scope === 'project') {
    // Pfad je Treffer aus den sichtbaren Ordnern (unsichtbare Vorfahren werden ausgelassen)
    const byId = new Map((await visibleFolders(q, projectId, access)).map((f) => [f.id, f]));
    for (const f of files) {
      const path: string[] = [];
      for (let id = f.folderId, guard = 0; id && guard < 64; guard++) {
        const node = byId.get(id);
        if (!node) break;
        path.unshift(node.name);
        id = node.parentId;
      }
      f.path = path;
    }
  }
  return {
    files,
    total,
    typeCounts: Object.fromEntries(groups.map((g) => [g.g, g.n])),
    uploaders: uploaders.filter((u): u is { id: string; n: number } => !!u.id),
    tagCounts: Object.fromEntries(tagRows.map((r) => [r.id, r.n])),
  };
}
