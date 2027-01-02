import { displayFileName } from '../files/displayName.js';
import { excerptOf } from '../comments/service.js';
import { apiOpenWorkspace } from '../policies/rules.js';
import { Hono } from 'hono';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { parseTaskKey } from '@werft/domain';
import type { SearchResultDto } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { crossCondition, crossTaskCondition, restrictedProjects, toolMap } from '../access/service.js';
import { fullSearchQuery } from '@werft/contracts';
import { badRequest } from '../../app/errors.js';
import { fullSearch, searchOptions, contentLocation } from './service.js';
import { fileMatch, pageMatch } from './sources.js';

/**
 * Search for the command palette (package P7): projects and tasks that the person is allowed to see – across
 * all workspaces in which he is active.
 */
export const search = new Hono<AppEnv>();
for (const [path, handler] of [['/search/full',fullSearch],['/search/options',searchOptions]] as const) {
  search.get(path,async c=>{
    const input=fullSearchQuery.safeParse(c.req.query());
    if (!input.success) throw badRequest('Ungültige Suchfilter.');
    c.header('Cache-Control','no-store');
    return c.json(await handler(requireUser(c),input.data));
  });
}
search.get('/search/location',async c=>{
 const input=fullSearchQuery.safeParse(c.req.query());
 const id=c.req.query('id');
 if(!input.success || !input.data.project || !input.data.kind || !id || !/^[0-9a-f-]{36}$/.test(id)) throw notFound();
 c.header('Cache-Control','no-store');
 return c.json(await contentLocation(requireUser(c),input.data,id));
});
const { project, projectMember, workspaceMember, task, file, folder, docPage, docContent, talkTopic } = schema;
const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;

search.get('/search', async (c) => {
  const user = requireUser(c);
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  if (q.length < 2) return c.json({ projects: [], tasks: [], files: [], pages: [], topics: [], journal: [], events: [], contacts: [] } satisfies SearchResultDto);
  const pattern = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  // Audit F16: “In this project” – limit search to one project (island); without indication everywhere
  const only = c.req.query('project');
  if (only && !/^[0-9a-f-]{36}$/i.test(only)) throw notFound();
  const visible = and(
    only ? eq(project.id, only) : undefined,
    eq(projectMember.userId, user.id),
    sql`exists (select 1 from ${workspaceMember} wm where wm.workspace_id = ${project.workspaceId} and wm.user_id = ${user.id} and not wm.suspended)`,
    // ADR 0375: API access leaves out workspaces that switched it off
    apiOpenWorkspace(project.workspaceId),
  );
  // Access area (P15): only visible in projects with hidden areas
  const restricted = await restrictedProjects(db, user.id);
  const projects = await db
    .select({ id: project.id, name: project.name, color: project.color, archivedAt: project.archivedAt })
    .from(project)
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(project.trashedAt), ilike(project.name, pattern)))
    .orderBy(sql`${project.archivedAt} is not null`, desc(project.lastActivityAt))
    .limit(8);
  // P25: "course-42" finds exactly this task (also via an earlier abbreviation) - it is in front
  const asKey = parseTaskKey(q);
  const keyMatch = asKey
    ? sql`(${task.number} = ${asKey.number} and (${project.key} = ${asKey.key} or coalesce(${project.settings}->'formerKeys', '[]'::jsonb) ? ${asKey.key}))`
    : sql`false`;
  // Keep the title predicate on the indexed column. Resolve role matches only in projects
  // where the caller has access to personal data. The outer query still enforces task visibility.
  const lr = schema.linkRole;
  const roleTasks = db.select({ id: lr.targetId }).from(lr)
    .innerJoin(project, eq(project.id, lr.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(project.archivedAt), eq(lr.targetKind, 'task'), sql`${lr.contactId} is not null`,
      or(ilike(lr.role, pattern), ilike(lr.contribution, pattern)), sql`(${projectMember.role} = 'lead' or (${projectMember.role} = 'member' and coalesce(${projectMember.guestAccess}, 'edit') = 'edit' and (${projectMember.guestTools} is null or 'people' = any(${projectMember.guestTools})) and coalesce(${project.settings}->'peopleAccess', '[]'::jsonb) ? ${user.id}) or (${projectMember.role} = 'guest' and 'people' = any(coalesce(${projectMember.guestTools}, '{}'::text[])))) and ${project.settings}->'tools' ? 'people'`));
  const roleMatch = sql`${task.id} = any(array(${roleTasks}))`;
  // ADR 0448: bound the per-project work for broad searches. Membership count only
  // selects a query plan. Both paths apply current access checks before limiting.
  const perProject = !asKey && (only || (await db.select({ id: projectMember.projectId }).from(projectMember)
    .where(eq(projectMember.userId, user.id)).limit(9)).length <= 8);
  const matches = and(isNull(task.archivedAt), or(ilike(task.title, pattern), keyMatch, roleMatch),
    crossTaskCondition(restricted, task.projectId, task.id, task.areaId));
  const order = [sql`${task.completedAt} is not null`, desc(task.updatedAt), task.id];
  const fields = { id: task.id, number: task.number, title: task.title, projectId: task.projectId, completedAt: task.completedAt };
  const top = db.select({ ...fields, updatedAt: task.updatedAt }).from(task)
    .where(and(eq(task.projectId, project.id), matches)).orderBy(...order).limit(20).as('top_tasks');
  const tasks = perProject
    ? await db.select({ id: top.id, number: top.number, key: project.key, title: top.title, projectId: top.projectId, projectName: project.name, completedAt: top.completedAt })
      .from(project).innerJoin(projectMember, eq(projectMember.projectId, project.id))
      .innerJoinLateral(top, sql`true`)
      .where(and(visible, isNull(project.archivedAt)))
      .orderBy(sql`${top.completedAt} is not null`, desc(top.updatedAt), top.id).limit(20)
    : await db.select({ ...fields, key: project.key, projectName: project.name }).from(task)
      .innerJoin(project, eq(project.id, task.projectId))
      .innerJoin(projectMember, eq(projectMember.projectId, project.id))
      .where(and(visible, isNull(project.archivedAt), matches))
      .orderBy(...(asKey ? [sql`${keyMatch} desc`] : []), ...order).limit(20);
  // Files only from projects with a switched-on storage (hidden = not in the way, data stay)
  const files = await db
    .select({ id: file.id, name: displayFileName, projectId: file.projectId, projectName: project.name, folderId: file.folderId })
    .from(file)
    .innerJoin(project, eq(project.id, file.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(file.deletedAt), isNull(project.archivedAt), sql`${project.settings}->'tools' ? 'files'`, fileMatch(pattern), crossCondition(toolMap(restricted, 'files'), file.projectId, fileArea)))
    .orderBy(desc(file.updatedAt))
    .limit(10);
  // Pages (P12): Title or content; only with notes connected, never from the trash
  const pages = await db
    .select({
      id: docPage.id,
      title: docPage.title,
      projectId: docPage.projectId,
      projectName: project.name,
      excerpt: sql<string | null>`case when ${docPage.title} ilike ${pattern} then null else substring(${docContent.text} from greatest(1, strpos(lower(${docContent.text}), lower(${q})) - 40) for 120) end`,
    })
    .from(docPage)
    .innerJoin(docContent, eq(docContent.pageId, docPage.id))
    .innerJoin(project, eq(project.id, docPage.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(docPage.archivedAt), isNull(project.archivedAt), sql`${project.settings}->'tools' ? 'docs'`, (only ? sql`(${docPage.title} ilike ${pattern} or ${docContent.text} ilike ${pattern})` : pageMatch(pattern)) /* ADR 0277: one project – its pages are few, scan them; across projects – trigram indexes */, crossCondition(toolMap(restricted, 'docs'), docPage.projectId, docPage.areaId)))
    .orderBy(sql`${docPage.title} ilike ${pattern} desc`, desc(docPage.updatedAt))
    .limit(10);
  // Topics of the conversations (P13): Title or opening text; open before completed
  const topics = await db
    .select({ id: talkTopic.id, title: talkTopic.title, projectId: talkTopic.projectId, projectName: project.name, resolvedAt: talkTopic.resolvedAt })
    .from(talkTopic)
    .innerJoin(project, eq(project.id, talkTopic.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(talkTopic.deletedAt), isNull(project.archivedAt), sql`${project.settings}->'tools' ? 'talk'`, sql`(${talkTopic.title} ilike ${pattern} or ${talkTopic.body} ilike ${pattern})`, crossCondition(toolMap(restricted, 'talk'), talkTopic.projectId, talkTopic.areaId)))
    .orderBy(sql`${talkTopic.resolvedAt} is not null`, desc(talkTopic.lastActivityAt))
    .limit(10);
  const journal = await db.select({ id: schema.journalEntry.id, title: schema.journalEntry.title, projectId: project.id, projectName: project.name }).from(schema.journalEntry).innerJoin(project, eq(project.id, schema.journalEntry.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), isNull(schema.journalEntry.archivedAt), sql`${project.settings}->'tools' ? 'journal'`, or(ilike(schema.journalEntry.title, pattern), ilike(schema.journalEntry.body, pattern)), crossCondition(toolMap(restricted, 'journal'), schema.journalEntry.projectId, schema.journalEntry.areaId))).orderBy(desc(schema.journalEntry.occurredOn)).limit(10);
  // 0.315: Votes – like Journal in all projects, only with connected tool and visible area
  const pl = schema.poll;
  const polls = await db.select({ id: pl.id, title: pl.title, projectId: project.id, projectName: project.name, state: pl.state }).from(pl).innerJoin(project, eq(project.id, pl.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), sql`${project.settings}->'tools' ? 'polls'`, or(ilike(pl.title, pattern), ilike(pl.description, pattern)), crossCondition(toolMap(restricted, 'polls'), pl.projectId, pl.areaId))).orderBy(sql`${pl.state} = 'closed'`, desc(pl.updatedAt)).limit(10);
  const events = only ? await db.select({ id: schema.projectEvent.id, title: schema.projectEvent.title, projectId: project.id, projectName: project.name }).from(schema.projectEvent).innerJoin(project, eq(project.id, schema.projectEvent.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), ilike(schema.projectEvent.title, pattern), crossCondition(toolMap(restricted, 'events'), schema.projectEvent.projectId, schema.projectEvent.areaId))).limit(10) : [];
  const contacts = only ? await db.select({ id: schema.projectContact.id, title: schema.projectContact.name, projectId: project.id, projectName: project.name }).from(schema.projectContact).innerJoin(project, eq(project.id, schema.projectContact.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), sql`(${projectMember.role} = 'lead' or (${projectMember.role} = 'member' and coalesce(${projectMember.guestAccess}, 'edit') = 'edit' and (${projectMember.guestTools} is null or 'people' = any(${projectMember.guestTools})) and coalesce(${project.settings}->'peopleAccess', '[]'::jsonb) ? ${user.id}) or (${projectMember.role} = 'guest' and 'people' = any(coalesce(${projectMember.guestTools}, '{}'::text[]))))`, ilike(schema.projectContact.name, pattern), crossCondition(restricted, schema.projectContact.projectId, schema.projectContact.areaId))).limit(10) : [];
  // Project references: comments always inherit the view of their task.
  const cm = schema.comment, dr = schema.decisionRequest, ap = schema.approval;
  const commentRows = only ? await db.select({ id: cm.id, body: cm.body, taskId: task.id, taskTitle: task.title, projectId: task.projectId })
    .from(cm).innerJoin(task, eq(task.id, cm.taskId)).innerJoin(project, eq(project.id, task.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), isNull(task.archivedAt), isNull(cm.deletedAt), or(ilike(sql`concat_ws(' ', ${cm.body}, ${cm.protocol}->>'expectation', ${cm.protocol}->>'result', ${cm.protocol}->'quote'->>'name', ${cm.protocol}->'quote'->>'origin', ${cm.protocol}->'quote'->>'note')`, pattern), ilike(task.title, pattern), keyMatch), crossTaskCondition(restricted, task.projectId, task.id, task.areaId)))
    .orderBy(desc(cm.createdAt)).limit(15) : [];
  const comments = await Promise.all(commentRows.map(async ({ body, ...row }) => ({ ...row, title: await excerptOf(db, row.projectId, body) })));
  const decisions = only ? await db.select({ id: dr.id, title: dr.question, projectId: project.id })
    .from(dr).innerJoin(project, eq(project.id, dr.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), sql`${dr.state} <> 'draft'`, ilike(dr.question, pattern), crossCondition(toolMap(restricted, 'approvals'), dr.projectId, dr.areaId))).limit(10) : [];
  const approvalArea = sql`case when ${ap.targetKind} = 'page' then (select d.area_id from doc_page d where d.id = ${ap.targetId} and d.archived_at is null) else (select fo.area_id from file f join folder fo on fo.id = f.folder_id where f.id = ${ap.targetId} and f.deleted_at is null) end`;
  // Decrees are only visible as long as their contents exist and are also visible.
  const approvalRows = only ? await db.select({ id: ap.id, title: ap.title, projectId: project.id, state: ap.state, versionNumber: ap.versionNumber, createdAt: ap.createdAt })
    .from(ap).innerJoin(project, eq(project.id, ap.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).leftJoin(task, and(eq(ap.targetKind, 'task'), eq(task.id, ap.targetId)))
    .where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), ilike(ap.title, pattern), or(
      and(eq(ap.targetKind, 'task'), eq(task.projectId, ap.projectId), isNull(task.archivedAt), crossTaskCondition(restricted, task.projectId, task.id, task.areaId)),
      and(sql`${ap.targetKind} <> 'task'`, or(
        and(sql`${ap.targetKind} = 'page' and exists(select 1 from doc_page d where d.id = ${ap.targetId} and d.project_id = ${ap.projectId} and d.archived_at is null)`, crossCondition(toolMap(restricted, 'docs'), ap.projectId, approvalArea)),
        and(sql`${ap.targetKind} = 'file' and exists(select 1 from file f where f.id = ${ap.targetId} and f.project_id = ${ap.projectId} and f.deleted_at is null)`, crossCondition(toolMap(restricted, 'files'), ap.projectId, approvalArea)),
      )))))
    .orderBy(desc(ap.createdAt)).limit(15) : [];
  return c.json({
    ...(comments.length ? { comments } : {}),
    ...(decisions.length ? { decisions } : {}),
    ...(approvalRows.length ? { approvals: approvalRows.map(x => ({ ...x, createdAt: x.createdAt.toISOString() })) } : {}),
    ...(polls.length ? { polls: polls.map(({ state, ...x }) => ({ ...x, closed: state === 'closed' })) } : {}),
    journal, events, contacts,
    files,
    pages,
    topics: topics.map((x) => ({ id: x.id, title: x.title, projectId: x.projectId, projectName: x.projectName, resolved: !!x.resolvedAt })),
    projects: projects.map((p) => ({ id: p.id, name: p.name, color: p.color, archived: !!p.archivedAt })),
    tasks: tasks.map((t) => ({ id: t.id, key: `${t.key}-${t.number}`, title: t.title, projectId: t.projectId, projectName: t.projectName, completed: !!t.completedAt })),
  } satisfies SearchResultDto);
});

/**
 * P25: Resolve task keys (links "/a/course-42", mentions in the text).Over all workspaces of the person, even
 * earlier abbreviations; only what he sees - otherwise 404 as everywhere.
 */
search.get('/keys/:key', async (c) => {
  const user = requireUser(c);
  const k = parseTaskKey(c.req.param('key'));
  if (!k) throw notFound();
  const restricted = await restrictedProjects(db, user.id);
  const rows = await db
    .select({ taskId: task.id, projectId: task.projectId, current: sql<boolean>`${project.key} = ${k.key}` })
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .innerJoin(projectMember, and(eq(projectMember.projectId, project.id), eq(projectMember.userId, user.id)))
    .where(
      and(
        eq(task.number, k.number),
        isNull(task.archivedAt),
        apiOpenWorkspace(project.workspaceId),
        sql`(${project.key} = ${k.key} or coalesce(${project.settings}->'formerKeys', '[]'::jsonb) ? ${k.key})`,
        sql`exists (select 1 from ${workspaceMember} wm where wm.workspace_id = ${project.workspaceId} and wm.user_id = ${user.id} and not wm.suspended)`,
        crossTaskCondition(restricted, task.projectId, task.id, task.areaId),
      ),
    )
    .orderBy(sql`${project.key} = ${k.key} desc`)
    .limit(1);
  if (rows[0]) return c.json({ projectId: rows[0].projectId, taskId: rows[0].taskId });
  // ADR 0123: moved to another project – the old key leads to the task, if the person sees it there
  const moved = await db
    .select({ taskId: task.id, projectId: task.projectId })
    .from(schema.taskMoved)
    .innerJoin(project, eq(project.id, schema.taskMoved.fromProjectId))
    .innerJoin(task, eq(task.id, schema.taskMoved.taskId))
    .innerJoin(projectMember, and(eq(projectMember.projectId, task.projectId), eq(projectMember.userId, user.id)))
    .where(
      and(
        eq(schema.taskMoved.fromNumber, k.number),
        isNull(task.archivedAt),
        sql`(${project.key} = ${k.key} or coalesce(${project.settings}->'formerKeys', '[]'::jsonb) ? ${k.key})`,
        crossTaskCondition(restricted, task.projectId, task.id, task.areaId),
      ),
    )
    .limit(1);
  if (!moved[0]) throw notFound();
  return c.json({ projectId: moved[0].projectId, taskId: moved[0].taskId, moved: true });
});
