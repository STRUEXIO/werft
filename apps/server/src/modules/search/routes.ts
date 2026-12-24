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
import { pageMatch } from './sources.js';

/**
 * Suche für die Befehlspalette (Paket P7): Projekte und Aufgaben, die die Person sehen darf – über alle
 * Workspaces, in denen sie aktiv ist. Gelöschte Aufgaben nie; Erledigte nach den offenen.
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
  // Audit F16: „In diesem Projekt“ – Suche auf ein Projekt beschränken (Insel); ohne Angabe überall
  const only = c.req.query('project');
  if (only && !/^[0-9a-f-]{36}$/i.test(only)) throw notFound();
  const visible = and(
    only ? eq(project.id, only) : undefined,
    eq(projectMember.userId, user.id),
    sql`exists (select 1 from ${workspaceMember} wm where wm.workspace_id = ${project.workspaceId} and wm.user_id = ${user.id} and not wm.suspended)`,
    // ADR 0375: API access leaves out workspaces that switched it off
    apiOpenWorkspace(project.workspaceId),
  );
  // Zugriffsbereich (P15): in Projekten mit verborgenen Bereichen nur Sichtbares
  const restricted = await restrictedProjects(db, user.id);
  const projects = await db
    .select({ id: project.id, name: project.name, color: project.color, archivedAt: project.archivedAt })
    .from(project)
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(project.trashedAt), ilike(project.name, pattern)))
    .orderBy(sql`${project.archivedAt} is not null`, desc(project.lastActivityAt))
    .limit(8);
  // P25: „KURS-42“ findet genau diese Aufgabe (auch über ein früheres Kürzel) – sie steht vorn
  const asKey = parseTaskKey(q);
  const keyMatch = asKey
    ? sql`(${task.number} = ${asKey.number} and (${project.key} = ${asKey.key} or coalesce(${project.settings}->'formerKeys', '[]'::jsonb) ? ${asKey.key}))`
    : sql`false`;
  // ADR 0135: Rolle/Beitrag einer Person findet die Aufgabe – nur für Personen mit Personendaten-Recht im Projekt
  const roleMatch = sql`(${projectMember.role} = 'lead' or (${projectMember.role} = 'member' and coalesce(${projectMember.guestAccess}, 'edit') = 'edit' and (${projectMember.guestTools} is null or 'people' = any(${projectMember.guestTools})) and coalesce(${project.settings}->'peopleAccess', '[]'::jsonb) ? ${user.id}) or (${projectMember.role} = 'guest' and 'people' = any(coalesce(${projectMember.guestTools}, '{}'::text[])))) and ${project.settings}->'tools' ? 'people' and ${task.id} in (select lr.target_id from ${schema.linkRole} lr where lr.contact_id is not null and (lr.role ilike ${pattern} or lr.contribution ilike ${pattern}))`;
  const tasks = await db
    .select({ id: task.id, number: task.number, key: project.key, title: task.title, projectId: task.projectId, projectName: project.name, completedAt: task.completedAt })
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(task.archivedAt), isNull(project.archivedAt), or(sql`${task.id} in (select t2.id from ${task} t2 where t2.title ilike ${pattern})`, keyMatch, roleMatch), crossTaskCondition(restricted, task.projectId, task.id, task.areaId)))
    .orderBy(...(asKey ? [sql`${keyMatch} desc`] : []), sql`${task.completedAt} is not null`, desc(task.updatedAt))
    .limit(20);
  // Dateien nur aus Projekten mit zugeschalteter Ablage (ausgeblendet = nicht im Weg, Daten bleiben)
  const files = await db
    .select({ id: file.id, name: file.name, projectId: file.projectId, projectName: project.name, folderId: file.folderId })
    .from(file)
    .innerJoin(project, eq(project.id, file.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(file.deletedAt), isNull(project.archivedAt), sql`${project.settings}->'tools' ? 'files'`, ilike(file.name, pattern), crossCondition(toolMap(restricted, 'files'), file.projectId, fileArea)))
    .orderBy(desc(file.updatedAt))
    .limit(10);
  // Seiten (P12): Titel oder Inhalt; nur mit zugeschalteten Notizen, nie aus dem Papierkorb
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
  // Themen der Gespräche (P13): Titel oder Eröffnungstext; offene vor erledigten
  const topics = await db
    .select({ id: talkTopic.id, title: talkTopic.title, projectId: talkTopic.projectId, projectName: project.name, resolvedAt: talkTopic.resolvedAt })
    .from(talkTopic)
    .innerJoin(project, eq(project.id, talkTopic.projectId))
    .innerJoin(projectMember, eq(projectMember.projectId, project.id))
    .where(and(visible, isNull(talkTopic.deletedAt), isNull(project.archivedAt), sql`${project.settings}->'tools' ? 'talk'`, sql`(${talkTopic.title} ilike ${pattern} or ${talkTopic.body} ilike ${pattern})`, crossCondition(toolMap(restricted, 'talk'), talkTopic.projectId, talkTopic.areaId)))
    .orderBy(sql`${talkTopic.resolvedAt} is not null`, desc(talkTopic.lastActivityAt))
    .limit(10);
  const journal = await db.select({ id: schema.journalEntry.id, title: schema.journalEntry.title, projectId: project.id, projectName: project.name }).from(schema.journalEntry).innerJoin(project, eq(project.id, schema.journalEntry.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), isNull(schema.journalEntry.archivedAt), sql`${project.settings}->'tools' ? 'journal'`, or(ilike(schema.journalEntry.title, pattern), ilike(schema.journalEntry.body, pattern)), crossCondition(toolMap(restricted, 'journal'), schema.journalEntry.projectId, schema.journalEntry.areaId))).orderBy(desc(schema.journalEntry.occurredOn)).limit(10);
  // 0.315: Abstimmungen – wie Journal in allen Projekten, nur mit zugeschaltetem Werkzeug und sichtbarem Bereich
  const pl = schema.poll;
  const polls = await db.select({ id: pl.id, title: pl.title, projectId: project.id, projectName: project.name, state: pl.state }).from(pl).innerJoin(project, eq(project.id, pl.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), sql`${project.settings}->'tools' ? 'polls'`, or(ilike(pl.title, pattern), ilike(pl.description, pattern)), crossCondition(toolMap(restricted, 'polls'), pl.projectId, pl.areaId))).orderBy(sql`${pl.state} = 'closed'`, desc(pl.updatedAt)).limit(10);
  const events = only ? await db.select({ id: schema.projectEvent.id, title: schema.projectEvent.title, projectId: project.id, projectName: project.name }).from(schema.projectEvent).innerJoin(project, eq(project.id, schema.projectEvent.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), ilike(schema.projectEvent.title, pattern), crossCondition(toolMap(restricted, 'events'), schema.projectEvent.projectId, schema.projectEvent.areaId))).limit(10) : [];
  const contacts = only ? await db.select({ id: schema.projectContact.id, title: schema.projectContact.name, projectId: project.id, projectName: project.name }).from(schema.projectContact).innerJoin(project, eq(project.id, schema.projectContact.projectId)).innerJoin(projectMember, eq(projectMember.projectId, project.id)).where(and(visible, isNull(project.archivedAt), isNull(project.trashedAt), sql`(${projectMember.role} = 'lead' or (${projectMember.role} = 'member' and coalesce(${projectMember.guestAccess}, 'edit') = 'edit' and (${projectMember.guestTools} is null or 'people' = any(${projectMember.guestTools})) and coalesce(${project.settings}->'peopleAccess', '[]'::jsonb) ? ${user.id}) or (${projectMember.role} = 'guest' and 'people' = any(coalesce(${projectMember.guestTools}, '{}'::text[]))))`, ilike(schema.projectContact.name, pattern), crossCondition(restricted, schema.projectContact.projectId, schema.projectContact.areaId))).limit(10) : [];
  // Bezüge im Projekt: Kommentare erben immer die Sicht auf ihre Aufgabe. Keine Freigabe-Entwürfe.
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
  // Abnahmen sind nur sichtbar, solange ihr Inhalt besteht und ebenfalls sichtbar ist.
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
 * P25: Aufgaben-Schlüssel auflösen (Links „/a/KURS-42“, Erwähnungen im Text). Über alle Workspaces der Person,
 * auch frühere Kürzel; nur, was sie sieht – sonst 404 wie überall.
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
  // ADR 0123: in ein anderes Projekt verschoben – der alte Schlüssel führt zur Aufgabe, sofern die Person sie dort sieht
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
