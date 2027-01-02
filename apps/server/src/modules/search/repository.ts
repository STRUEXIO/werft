import { displayActivity, activityText } from '../files/displayName.js';
import { excerptOf } from '../comments/service.js';
import { and, eq, inArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { ActivityMeta, FullSearchQuery, SearchContentHit, SearchKind, SearchTool } from '@werft/contracts';
import { config } from '../../app/config.js';
import { db, schema as s } from '../../platform/db/index.js';
import { areaCondition, eventCondition, intakeCondition, seesData, seesStructure, seesTool, taskCondition } from '../access/service.js';
import { scopeCondition } from '../areas/service.js';
import type { SearchContext, SearchProject } from './policy.js';
import { contentSources, nullText, type ContentSource } from './sources.js';

export interface ContentCursor { at: string; kind: SearchKind; id: string }
const pattern = (q: string) => `%${q.replace(/[\\%_]/g, m => '\\' + m)}%`;
const period = (date: SQLWrapper, q: FullSearchQuery) => and(q.from ? sql`${date} >= ${q.from}::date` : undefined, q.to ? sql`${date} <= ${q.to}::date` : undefined);

function sourceAccess(p: SearchProject, d: ContentSource, actorId: string): SQL | undefined | false {
  if (d.tool !== 'tasks' && !p.project.settings?.tools?.includes(d.tool)) return false;
  if (!seesTool(p.access, d.tool)) return false;
  if (d.tool === 'people' && !p.people || d.tool === 'goals' && p.access.guest) return false;
  if ((d.tool === 'budget' || d.tool === 'intake') && !seesData(p.access, d.tool)) return false;
  const area = d.taskId ? taskCondition(p.access, d.taskId as never, d.area as never) : areaCondition(p.access, d.area as never);
  if (d.kind === 'decision') return and(area, sql`(${s.decisionRequest.state}<>'draft' or ${s.decisionRequest.createdBy}=${actorId})`);
  if (d.tool === 'intake') return and(area, intakeCondition(p.access, d.area as never, s.intakeItem.assigneeId));
  if (d.kind === 'shift' && !seesData(p.access, 'resources')) return and(area, eq(s.projectShift.userId, actorId));
  return area;
}

/** Every branch applies membership and content visibility before sorting, limits and previews. */
export async function contentRows(ctx: SearchContext, q: FullSearchQuery, after?: ContentCursor, ids?: string[]): Promise<SearchContentHit[]> {
  const branches: SQL[] = [];
  for (const d of contentSources) {
    if (q.kind && q.kind !== d.kind || q.tool && q.tool !== d.tool || q.state !== 'all' && d.kind !== 'task') continue;
    const allowed = ctx.projects.flatMap(p => {
      const rule = sourceAccess(p, d, ctx.actorId);
      return rule === false ? [] : [and(sql`${d.project}=${p.project.id}::uuid`, rule)!];
    });
    if (!allowed.length) continue;
    const person = q.person === 'me' ? ctx.actorId : q.person;
    const responsible = person && q.relation === 'responsible' ? d.responsible?.(person) ?? sql`false` : undefined;
    const at = sql`date_trunc('milliseconds', ${d.updated})`;
    const date = q.dateField === 'due' ? d.due : sql`(${q.dateField === 'created' ? d.created : d.updated} at time zone ${config.timeZone})::date`;
    if (!date) continue;
    const where = and(sql`(${sql.join(allowed, sql` or `)})`, d.active, scopeCondition(ctx.area, d.area as never),
      ids ? sql`${d.id}::text in (${sql.join(ids.map(id => sql`${id}`), sql`,`)})` : undefined,
      q.q ? sql`(${d.match ? d.match(pattern(q.q), ctx.projects.map((p) => p.project.id)) : sql`${d.text} ilike ${pattern(q.q)}`}${d.key ? sql` or ${d.key} ilike ${pattern(q.q)}` : sql``})` : undefined,
      person && q.relation === 'created' ? sql`${d.creator}=${person}` : responsible,
      period(date, q), q.state !== 'all' ? sql`${d.completed}=${q.state === 'done'}` : undefined,
      after ? sql`(${at}<${after.at}::timestamptz or (${at}=${after.at}::timestamptz and (${d.kind}::text>${after.kind}::text or (${d.kind}::text=${after.kind}::text and ${d.id}::text>${after.id}))))` : undefined);
    const document = d.kind === 'file' ? sql`${s.file.currentVersionId}` : sql`null::uuid`;
    branches.push(sql`select ${document} as document_id,${d.id}::text as id,${d.kind}::text as kind,${d.tool}::text as tool,${d.project}::text as "projectId",${s.project.name} as "projectName",${d.title} as title,${d.area}::text as "areaId",${at} as at,${d.completed ?? sql`null::boolean`} as completed,${d.key ?? nullText} as "taskKey",${d.container ?? nullText}::text as "containerId",${d.kind === 'comment' ? s.comment.body : nullText} as "commentBody" from ${d.table} join ${s.project} on ${s.project.id}=${d.project} where ${where}`);
  }
  if (!branches.length || ids?.length === 0) return [];
  const rows = await db.execute(sql`select hits.*, preview.snippet, (select v.number from file_version v where v.id=hits.document_id) as version_number, preview.slide, preview.page, preview.sheet from
    (select * from (${sql.join(branches, sql` union all `)}) hits order by at desc,kind collate "C",id collate "C" limit ${ids ? Math.max(100, ids.length * 2) : q.limit + 1}) hits
    left join lateral (
      select substr(part, greatest(1, strpos(lower(part), lower(${q.q}::text)) - 55), 180) as snippet,
        case when x.format='pptx' then n::int end as slide,
        case when x.format='pdf' then n::int end as page, x.sheet_names ->> (n::int - 1) as sheet
      from file_search_text x cross join lateral unnest(string_to_array(x.body, chr(12))) with ordinality as pages(part,n)
      where ${!!q.q} and x.version_id=hits.document_id and x.format in ('pdf','docx','xlsx','pptx')
        and right(lower(hits.title), length(x.format)+1) = '.' || x.format and part ilike ${pattern(q.q)}
      order by n limit 1
    ) preview on true order by at desc,kind collate "C",id collate "C"`) as unknown as (SearchContentHit & { document_id: string | null; version_number: number; snippet: string | null; slide: number | null; page: number | null; sheet: string | null; commentBody: string | null })[];
  return Promise.all(rows.map(async ({ document_id: _version, snippet, version_number, slide, page, sheet, commentBody, ...r }) => ({
    ...r, at: new Date(r.at).toISOString(),
    ...(version_number ? { documentVersion: version_number } : {}),
    ...(snippet ? { excerpt: snippet, ...(slide ? { documentSlide: slide } : {}), ...(sheet ? { documentSheet: sheet } : {}), ...(page ? { documentPage: page } : {}) } : {}),
    ...(commentBody ? { excerpt: await excerptOf(db, r.projectId, commentBody) } : {}),
  })));
}

const e = s.event;
const prefix = sql`split_part(${e.type},'.',1)`;
export const activityTool = sql`case when ${prefix} in ('task','comment','attachment','checklist','list','section','status') then 'tasks' when ${prefix} in ('page','doc') then 'docs' when ${prefix} in ('file','folder') then 'files' when ${prefix} in ('talk','topic','post','message') then 'talk' when ${prefix}='journal' then 'journal' when ${prefix} in ('event','registration') then 'events' when ${prefix} in ('contact','people') then 'people' when ${prefix}='intake' then 'intake' when ${prefix} in ('decision','approval','run') then 'approvals' when ${prefix} in ('goal','risk') then 'goals' when ${prefix} in ('budget','expense','commitment') then 'budget' when ${prefix} in ('shift','resource','booking') then 'resources' when ${prefix}='poll' then 'polls' else 'project' end`;
const activityKind = sql`case when ${prefix} in ('task','comment','file','folder','journal','intake','decision','goal','risk','shift','poll') then ${prefix} when ${prefix} in ('page','doc') then 'page' when ${prefix} in ('topic','post','talk') then 'topic' when ${prefix}='event' then 'event' when ${prefix} in ('people','contact','registration') then 'contact' when ${prefix}='budget' then 'budget' else 'project' end`;
const activityAction = sql`case when ${e.meta}->>'action' ~ '(created|added|started)$' then 'created' when ${e.meta}->>'action' ~ '(completed|resolved|approved|recorded|confirmed)$' then 'completed' when ${e.meta}->>'action' ~ '(moved|merged)$' then 'moved' when ${e.meta}->>'action' ~ '(deleted|archived|removed|cancelled|dissolved|withdrawn)$' then 'removed' when ${e.meta}->>'action' in ('commented','attached') then 'commented' when ${e.meta}->>'action' ~ 'assigned$' then 'assigned' when ${e.meta}->>'action' ~ '(updated|changed|version|reopened|restored|state|override)$' then 'changed' else 'other' end`;
export interface ActivityRow { seq: number; type: string; actorId: string | null; actorName: string | null; entityId: string | null; meta: ActivityMeta; createdAt: string; projectId: string; projectName: string; tool: SearchTool; kind: SearchKind }
export async function activityRows(ctx: SearchContext, q: FullSearchQuery, before?: number): Promise<ActivityRow[]> {
  const allowed = ctx.projects.map(p => and(eq(e.scopeId, p.project.id), eventCondition(p.access),
    p.access.guest ? eq(e.scoped, true) : undefined,
    !p.people ? sql`${prefix} not in ('people','contact','registration')` : undefined)!);
  if (!allowed.length) return [];
  const actor = q.person === 'me' ? ctx.actorId : q.person;
  const rows = await db.select({ seq: e.seq, type: e.type, actorId: e.actorId, actorName: s.user.name, entityId: e.entityId, meta: displayActivity, createdAt: e.createdAt, projectId: e.scopeId, projectName: s.project.name, tool: activityTool, kind: activityKind })
    .from(e).innerJoin(s.project, eq(s.project.id, e.scopeId)).leftJoin(s.user, eq(s.user.id, e.actorId))
    .where(and(eq(e.scopeType, 'project'), sql`${e.meta} is not null and ${e.seq} is not null`, sql`(${sql.join(allowed, sql` or `)})`,
      ctx.area !== undefined ? and(eq(e.scoped, true), scopeCondition(ctx.area, e.areaId)) : undefined,
      before !== undefined ? sql`${e.seq}<${before}` : undefined,
      q.q ? sql`concat_ws(' ',${activityText},${s.user.name}) ilike ${pattern(q.q)}` : undefined,
      actor ? actor === 'system' ? sql`${e.actorId} is null` : eq(e.actorId, actor) : undefined,
      q.tool ? sql`${activityTool}=${q.tool}` : undefined, q.kind ? sql`${activityKind}=${q.kind}` : undefined,
      q.action ? sql`${activityAction}=${q.action}` : undefined, period(sql`(${e.createdAt} at time zone ${config.timeZone})::date`, q)))
    .orderBy(sql`${e.seq} desc`).limit(q.limit + 1);
  return rows.map(r => ({ ...r, seq: r.seq!, meta: r.meta as ActivityMeta, createdAt: r.createdAt.toISOString(), tool: r.tool as SearchTool, kind: r.kind as SearchKind }));
}

export async function filterOptions(ctx: SearchContext) {
  const ids = ctx.projects.map(p => p.project.id);
  const people = ids.length ? await db.selectDistinct({ id: s.user.id, name: s.user.name }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(inArray(s.projectMember.projectId, ids)).orderBy(s.user.name, s.user.id) : [];
  const rows = ctx.projects.length === 1 ? await db.select({ id: s.area.id, name: s.area.name, parentId: s.area.parentId }).from(s.area).where(eq(s.area.projectId, ctx.projects[0]!.project.id)) : [];
  const seqs = ids.length ? await db.select({ id: e.scopeId, seq: sql<number>`coalesce(max(${e.seq}),0)` }).from(e).where(and(eq(e.scopeType, 'project'), inArray(e.scopeId, ids))).groupBy(e.scopeId) : [];
  return { projects: ctx.projects.map(p => ({ id: p.project.id, name: p.project.name, workspaceId: p.project.workspaceId, cursor: Number(seqs.find(e => e.id === p.project.id)?.seq ?? 0) })), people, areas: rows.filter(a => seesStructure(ctx.projects[0]!.access, a.id)) };
}
