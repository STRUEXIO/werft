import { displayFileName } from '../files/displayName.js';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { SearchKind, SearchTool } from '@werft/contracts';
import { schema as s } from '../../platform/db/index.js';

export interface ContentSource {
  kind: SearchKind; tool: SearchTool; table: SQLWrapper; id: SQLWrapper; project: SQLWrapper; area: SQLWrapper;
  title: SQLWrapper; text: SQLWrapper; created: SQLWrapper; updated: SQLWrapper; creator: SQLWrapper;
  active: SQL; responsible?: (person: string) => SQL; due?: SQLWrapper;
  taskId?: SQLWrapper; container?: SQLWrapper; completed?: SQLWrapper; key?: SQLWrapper;
  /** ADR 0277: match per column (or via id subquery across tables), so trigram indexes apply; default `text ilike` */
  match?: (pattern: string, projectIds: string[]) => SQL;
}
export const fileMatch = (p: string) => {
  // A pattern without a complete trigram can require scanning the entire GIN index.
  // Numeric references have no case variants. LIKE also avoids folding every
  // large candidate when many documents share the same digit trigrams.
  const matches = /^%[0-9() .:/-]+%$/.test(p)
    ? sql`select version_id, format from file_search_text where body like ${p}`
    : /[a-z0-9]{3}/i.test(p)
    ? sql`select version_id, format from werft_document_matches(${p})`
    : sql`select version_id, format from file_search_text where body ilike ${p}`;
  // A legacy alias is a provider label followed by eight hex digits. Only
  // include that extra candidate path when the literal can occur in an alias.
  const needle = p.slice(1, -1).toLowerCase();
  const possibleAlias = ['nextcloud · ', 'microsoft 365 · ', 'cloud · '].some(prefix =>
    prefix.includes(needle) || [...prefix, ''].some((_, i) => {
      const suffix = prefix.slice(i);
      return needle.startsWith(suffix) && /^[a-f0-9]{1,8}$/.test(needle.slice(suffix.length));
    }));
  const aliases = possibleAlias ? sql`union all select ref.file_id from file_version ref where ref.remote is not null` : sql``;
  return sql`${s.file.id} in (
    select "file".id from "file"
    where "file".id in (
      select f.id from file f where f.name ilike ${p}
      ${aliases}
    ) and ${displayFileName} ilike ${p}
    union all
    select f.id from (${matches}) m
      join file_version fv on fv.id = m.version_id and fv.remote is null
      join file f on f.id = fv.file_id and f.current_version_id = fv.id
    where m.format = case when lower(f.name) ~ '[.](txt|md)$' then 'plain'
      else substring(lower(f.name) from '[.](pdf|docx|xlsx|pptx)$') end
  )`;
};
const none = sql`null::text`;
const inProjects = (col: string, ids?: string[]) => (ids?.length ? sql` and ${sql.raw(col)} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`,`)})` : sql``);
/** ADR 0277: task title or description – as an id subquery, so the trigram indexes apply despite the per-project rules */
export const taskMatch = (p: string, projectIds?: string[]) =>
  sql`${s.task.id} in (select tt.id from ${s.task} tt where (tt.title ilike ${p} or tt.description ilike ${p})${inProjects('tt.project_id', projectIds)})`;
/** ADR 0277: page title or content – as an id subquery, so both trigram indexes apply (an OR across the join cannot) */
export const pageMatch = (p: string, projectIds?: string[]) => {
  return sql`${s.docPage.id} in (select dp.id from ${s.docPage} dp where dp.title ilike ${p}${inProjects('dp.project_id', projectIds)} union select dc.page_id from ${s.docContent} dc where dc.text ilike ${p}${inProjects('dc.project_id', projectIds)})`;
};
const personTask = (id: SQLWrapper) => (person: string) => person === 'none'
  ? sql`not exists(select 1 from ${s.taskAssignee} a where a.task_id = ${id})`
  : sql`exists(select 1 from ${s.taskAssignee} a where a.task_id = ${id} and a.user_id = ${person})`;
const owner = (col: SQLWrapper) => (person: string) => person === 'none' ? sql`${col} is null` : sql`${col} = ${person}`;

/** Static SQL descriptors only; user input never selects an SQL identifier. */
export const contentSources: ContentSource[] = [
  { kind: 'task', tool: 'tasks', table: s.task, id: s.task.id, project: s.task.projectId, area: s.task.areaId, title: s.task.title, text: sql`concat_ws(' ',${s.task.title},${s.task.description})`, match: (p, ids) => taskMatch(p, ids), created: s.task.createdAt, updated: s.task.updatedAt, creator: s.task.createdBy, active: sql`${s.task.archivedAt} is null`, responsible: personTask(s.task.id), due: s.task.dueDate, taskId: s.task.id, completed: sql`${s.task.completedAt} is not null`, container: s.task.listId, key: sql`${s.project.key} || '-' || ${s.task.number}::text` },
  { kind: 'page', tool: 'docs', table: sql`${s.docPage} left join ${s.docContent} on ${s.docContent.pageId}=${s.docPage.id}`, id: s.docPage.id, project: s.docPage.projectId, area: s.docPage.areaId, title: s.docPage.title, text: sql`concat_ws(' ',${s.docPage.title},${s.docContent.text})`, match: (p, ids) => pageMatch(p, ids), created: s.docPage.createdAt, updated: s.docPage.updatedAt, creator: s.docPage.createdBy, active: sql`${s.docPage.archivedAt} is null` },
  { kind: 'file', tool: 'files', table: sql`${s.file} left join ${s.folder} on ${s.folder.id}=${s.file.folderId} and ${s.folder.projectId}=${s.file.projectId}`, id: s.file.id, project: s.file.projectId, area: sql`${s.folder.areaId}`, title: displayFileName, text: displayFileName, created: s.file.createdAt, updated: s.file.updatedAt, creator: s.file.createdBy, active: sql`${s.file.deletedAt} is null`, container: s.file.folderId,
    match: fileMatch },
  { kind: 'folder', tool: 'files', table: s.folder, id: s.folder.id, project: s.folder.projectId, area: s.folder.areaId, title: s.folder.name, text: s.folder.name, created: s.folder.createdAt, updated: s.folder.createdAt, creator: s.folder.createdBy, active: sql`true`, container: s.folder.parentId },
  { kind: 'topic', tool: 'talk', table: s.talkTopic, id: s.talkTopic.id, project: s.talkTopic.projectId, area: s.talkTopic.areaId, title: s.talkTopic.title, text: sql`concat_ws(' ',${s.talkTopic.title},${s.talkTopic.body})`, match: (p) => sql`(${s.talkTopic.title} ilike ${p} or ${s.talkTopic.body} ilike ${p})`, created: s.talkTopic.createdAt, updated: s.talkTopic.lastActivityAt, creator: s.talkTopic.authorId, active: sql`${s.talkTopic.deletedAt} is null`, completed: sql`${s.talkTopic.resolvedAt} is not null` },
  { kind: 'journal', tool: 'journal', table: s.journalEntry, id: s.journalEntry.id, project: s.journalEntry.projectId, area: s.journalEntry.areaId, title: s.journalEntry.title, text: sql`concat_ws(' ',${s.journalEntry.title},${s.journalEntry.body})`, match: (p) => sql`(${s.journalEntry.title} ilike ${p} or ${s.journalEntry.body} ilike ${p})`, created: s.journalEntry.createdAt, updated: s.journalEntry.updatedAt, creator: s.journalEntry.authorId, active: sql`${s.journalEntry.archivedAt} is null` },
  { kind: 'event', tool: 'events', table: s.projectEvent, id: s.projectEvent.id, project: s.projectEvent.projectId, area: s.projectEvent.areaId, title: s.projectEvent.title, text: sql`concat_ws(' ',${s.projectEvent.title},${s.projectEvent.location},${s.projectEvent.notes})`, created: s.projectEvent.createdAt, updated: s.projectEvent.updatedAt, creator: s.projectEvent.createdBy, active: sql`true`, responsible: p => p === 'none' ? sql`cardinality(${s.projectEvent.responsibleIds})=0` : sql`${p}=any(${s.projectEvent.responsibleIds})`, due: s.projectEvent.startDay },
  { kind: 'contact', tool: 'people', table: s.projectContact, id: s.projectContact.id, project: s.projectContact.projectId, area: s.projectContact.areaId, title: s.projectContact.name, text: sql`concat_ws(' ',${s.projectContact.name},${s.projectContact.organization},${s.projectContact.email},${s.projectContact.note})`, created: s.projectContact.createdAt, updated: s.projectContact.updatedAt, creator: s.projectContact.createdBy, active: sql`true` },
  { kind: 'intake', tool: 'intake', table: s.intakeItem, id: s.intakeItem.id, project: s.intakeItem.projectId, area: s.intakeItem.areaId, title: s.intakeItem.subject, text: sql`concat_ws(' ',${s.intakeItem.subject},${s.intakeItem.result})`, created: s.intakeItem.receivedAt, updated: s.intakeItem.updatedAt, creator: s.intakeItem.createdBy, active: sql`true`, responsible: owner(s.intakeItem.assigneeId) },
  { kind: 'decision', tool: 'approvals', table: s.decisionRequest, id: s.decisionRequest.id, project: s.decisionRequest.projectId, area: s.decisionRequest.areaId, title: s.decisionRequest.question, text: sql`concat_ws(' ',${s.decisionRequest.question},${s.decisionRequest.context})`, created: s.decisionRequest.createdAt, updated: s.decisionRequest.updatedAt, creator: s.decisionRequest.createdBy, active: sql`true`, responsible: owner(s.decisionRequest.responsibleId), due: s.decisionRequest.dueDate },
  { kind: 'goal', tool: 'goals', table: s.projectGoal, id: s.projectGoal.id, project: s.projectGoal.projectId, area: s.projectGoal.areaId, title: s.projectGoal.title, text: sql`concat_ws(' ',${s.projectGoal.title},${s.projectGoal.note})`, created: s.projectGoal.createdAt, updated: s.projectGoal.updatedAt, creator: s.projectGoal.createdBy, active: sql`true`, responsible: owner(s.projectGoal.ownerId), due: s.projectGoal.dueDate },
  { kind: 'risk', tool: 'goals', table: s.projectRisk, id: s.projectRisk.id, project: s.projectRisk.projectId, area: s.projectRisk.areaId, title: s.projectRisk.title, text: sql`concat_ws(' ',${s.projectRisk.title},${s.projectRisk.cause})`, created: s.projectRisk.createdAt, updated: s.projectRisk.updatedAt, creator: s.projectRisk.createdBy, active: sql`true`, responsible: owner(s.projectRisk.ownerId) },
  { kind: 'budget', tool: 'budget', table: s.budgetLine, id: s.budgetLine.id, project: s.budgetLine.projectId, area: s.budgetLine.areaId, title: s.budgetLine.title, text: sql`concat_ws(' ',${s.budgetLine.title},${s.budgetLine.note})`, created: s.budgetLine.createdAt, updated: s.budgetLine.updatedAt, creator: s.budgetLine.createdBy, active: sql`true`, responsible: owner(s.budgetLine.responsibleId), due: s.budgetLine.periodEnd },
  { kind: 'shift', tool: 'resources', table: s.projectShift, id: s.projectShift.id, project: s.projectShift.projectId, area: s.projectShift.areaId, title: s.projectShift.title, text: sql`concat_ws(' ',${s.projectShift.title},${s.projectShift.location})`, created: s.projectShift.createdAt, updated: s.projectShift.updatedAt, creator: s.projectShift.createdBy, active: sql`true`, responsible: owner(s.projectShift.userId) },
  /** 0.315: polls – closed ones count as „done“ for the period/state display */
  { kind: 'poll', tool: 'polls', table: s.poll, id: s.poll.id, project: s.poll.projectId, area: s.poll.areaId, title: s.poll.title, text: sql`concat_ws(' ',${s.poll.title},${s.poll.description})`, match: (p) => sql`(${s.poll.title} ilike ${p} or ${s.poll.description} ilike ${p})`, created: s.poll.createdAt, updated: s.poll.updatedAt, creator: s.poll.createdBy, active: sql`true`, due: s.poll.deadline, completed: sql`${s.poll.state} = 'closed'` },
  { kind: 'comment', tool: 'tasks', table: sql`${s.comment} join ${s.task} on ${s.task.id}=${s.comment.taskId}`, id: s.comment.id, project: s.task.projectId, area: s.task.areaId, title: s.task.title, text: s.comment.body, created: s.comment.createdAt, updated: s.comment.createdAt, creator: s.comment.authorId, active: sql`${s.comment.deletedAt} is null and ${s.task.archivedAt} is null`, taskId: s.task.id, container: s.task.id, responsible: personTask(s.task.id) },
];
export const nullText = none;
