import { sql } from 'drizzle-orm';
import { db } from '../../platform/db/index.js';
import * as repo from './repository.js';

/**
 * ADR 0125: Project export before final deletion (only line, also in the trash); readable JSON with structure
 * and contents: lists, statuses, labels, tasks (with checklists and comments), notes as text, conversations
 * with decisions, events, file directory (without file contents), budget positions, goals and risks,
 * participation (role and contribution on the occasion, without name – ADR 0135); Not included: contact details
 * and receipts (personal data – own CSV export with retention period), times, file contents. Names appear only
 * as display name.
 */
const rows = async <T>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

export async function exportProject(projectId: string) {
  const p = (await repo.getProject(db, projectId))!;
  const name = sql`(select name from "user" u where u.id = x.author_id)`;
  const [lists, statuses, labels, tasks, checklist, comments, pages, topics, posts, decisions, events, folders, files, budget, goals, risks, participation] = await Promise.all([
    rows(sql`select id, name, archived_at is not null as archived from task_list where project_id = ${projectId} order by position`),
    rows(sql`select id, name, category from task_status where project_id = ${projectId} order by position`),
    rows(sql`select id, name, color from label where project_id = ${projectId} order by name`),
    rows(sql`select t.id, t.number, t.parent_id as "parentId", t.list_id as "listId", t.status_id as "statusId", t.title, t.description, t.priority,
      to_char(t.start_date, 'YYYY-MM-DD') as "startDate", to_char(t.due_date, 'YYYY-MM-DD') as "dueDate", t.milestone, t.completed_at as "completedAt",
      t.archived_at is not null as archived, t.fields, t.created_at as "createdAt",
      coalesce((select json_agg(l.label_id) from task_label l where l.task_id = t.id), '[]') as "labelIds",
      coalesce((select json_agg(u.name order by u.name) from task_assignee a join "user" u on u.id = a.user_id where a.task_id = t.id), '[]') as assignees
      from task t where t.project_id = ${projectId} order by t.number`),
    rows(sql`select task_id as "taskId", text, done from checklist_item where project_id = ${projectId} order by task_id, position`),
    rows(sql`select x.task_id as "taskId", ${name} as author, x.body, x.body_doc as "bodyDoc", x.protocol, x.created_at as "createdAt" from comment x where x.project_id = ${projectId} and x.deleted_at is null order by x.created_at`),
    rows(sql`select p.id, p.parent_id as "parentId", p.title, c.text, p.archived_at is not null as archived, p.updated_at as "updatedAt" from doc_page p left join doc_content c on c.page_id = p.id where p.project_id = ${projectId} order by p.position`),
    rows(sql`select x.id, x.title, x.body, x.body_doc as "bodyDoc", ${name} as author, x.created_at as "createdAt", x.resolved_at as "resolvedAt" from talk_topic x where x.project_id = ${projectId} and x.deleted_at is null order by x.created_at`),
    rows(sql`select x.id, x.topic_id as "topicId", ${name} as author, x.body, x.body_doc as "bodyDoc", x.created_at as "createdAt" from talk_post x where x.project_id = ${projectId} and x.deleted_at is null order by x.created_at`),
    rows(sql`select topic_id as "topicId", text, created_at as "createdAt" from talk_decision where project_id = ${projectId} order by created_at`),
    rows(sql`select id, title, all_day as "allDay", to_char(start_day, 'YYYY-MM-DD') as "startDay", to_char(end_day, 'YYYY-MM-DD') as "endDay", start_at as "startAt", end_at as "endAt", time_zone as "timeZone", location, online_url as "onlineUrl", notes, agenda, cancelled_at as "cancelledAt" from project_event where project_id = ${projectId} order by start_day, start_at`),
    rows(sql`select id, parent_id as "parentId", name from folder where project_id = ${projectId} order by name`),
    rows(sql`select f.id, f.folder_id as "folderId",
      case when v.remote is not null and (ds.kind is null or ds.kind in ('nextcloud', 'onedrive'))
        then (case ds.kind when 'onedrive' then 'Microsoft 365' when 'nextcloud' then 'Nextcloud' else 'Cloud' end) || ' · ' || left(f.id::text, 8) else f.name end as name,
      (select count(*)::int from file_version fv where fv.file_id = f.id) as versions,
      case when v.remote is not null and (ds.kind is null or ds.kind in ('nextcloud', 'onedrive')) then 0 else v.size end as size,
      f.updated_at as "updatedAt" from file f left join file_version v on v.id = f.current_version_id
      left join drive_service ds on ds.id::text = v.remote->>'serviceId'
      where f.project_id = ${projectId} and f.deleted_at is null order by name, f.id`),
    rows(sql`select title, category, plan_cents as "planCents", currency, note from budget_line where project_id = ${projectId} order by title`),
    rows(sql`select title, criterion, unit, baseline, target, to_char(due_date, 'YYYY-MM-DD') as "dueDate", state from project_goal where project_id = ${projectId} order by title`),
    rows(sql`select title, cause, event, impact, probability, severity, state from project_risk where project_id = ${projectId} order by title`),
    // ADR 0135: Participation without personal data – role and contribution on the occasion, only whether someone is assigned
    rows(sql`select target_kind as "targetKind", target_id as "targetId", role, contribution, contact_id is not null as assigned from link_role where project_id = ${projectId} order by created_at`),
  ]);
  return {
    format: 'werft-project-export',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    project: { id: p.id, name: p.name, key: p.key, color: p.color, createdAt: p.createdAt, archived: !!p.archivedAt, trashed: !!p.trashedAt, settings: { purpose: p.settings?.purpose ?? null, phase: p.settings?.phase ?? null, startDate: p.settings?.startDate ?? null, endDate: p.settings?.endDate ?? null } },
    lists,
    statuses,
    labels,
    tasks,
    checklist,
    comments,
    pages,
    topics,
    journal: await rows(sql`select x.id, x.title, x.kind, x.occurred_on as "occurredOn", x.area_id as "areaId", x.body, x.body_doc as "bodyDoc", ${name} as author, x.created_at as "createdAt", x.archived_at is not null as archived from journal_entry x where x.workspace_id = ${p.workspaceId} and x.project_id = ${projectId} order by x.occurred_on, x.id`),
    // ADR 0220: Comments on Journal Entries
    journalComments: await rows(sql`select c.id, c.journal_id as "journalId", c.body, (select u.name from "user" u where u.id = c.author_id) as author, c.created_at as "createdAt" from journal_comment c where c.workspace_id = ${p.workspaceId} and c.project_id = ${projectId} and c.deleted_at is null order by c.created_at, c.id`),
    posts,
    // Only published files, without private upload designs or storage paths.
    talkAttachments: await rows(sql`select id, target_kind as "targetKind", target_id as "targetId", name, mime, size from talk_attachment a where workspace_id = ${p.workspaceId} and project_id = ${projectId} and deleted_at is null and
      ((target_kind = 'journal' and exists(select 1 from journal_entry j where j.id = a.target_id)) or (target_kind = 'topic' and exists(select 1 from talk_topic t where t.id = a.target_id and t.deleted_at is null)) or
       (target_kind = 'post' and exists(select 1 from talk_post t join talk_topic tp on tp.id = t.topic_id where t.id = a.target_id and t.deleted_at is null and tp.deleted_at is null)) or
       (target_kind = 'message' and exists(select 1 from talk_message t where t.id = a.target_id and t.deleted_at is null))) order by created_at, id`),
    decisions,
    events,
    folders,
    files,
    budget,
    goals,
    participation,
    risks,
  };
}
