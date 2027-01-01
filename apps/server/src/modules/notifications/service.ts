import { AsyncLocalStorage } from 'node:async_hooks';
import { apiOpenWorkspace } from '../policies/rules.js';
import { and, desc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { memberAvatarUrl } from '../projects/avatars.js';
import type { FollowDto, NotificationDto, NotificationKind, NotificationPageDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { notifyInbox } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { rulesFor } from './preferences.js';
import { visibleConversation } from '../messenger/policy.js';
import { queuePush } from './push.js';
import { accessFor, areaCondition, restrictedProjects, seesTask, seesTool, stageOf, taskCondition, type Access, seesData } from '../access/service.js';

const { notification, taskFollower, projectMember, workspaceMember, project, user } = schema;
type Q = Tx | typeof db;

/**
 * Follows and notifications (package P6). Call other modules `follow` and `notify` in their Transaction on –
 * notification and change arise jointly or not at all; delivered upon commit ()NOTIFY.
 */

export async function follow(tx: Tx, projectId: string, taskId: string, userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  await tx
    .insert(taskFollower)
    .values(ids.map((userId) => ({ projectId, taskId, userId })))
    .onConflictDoNothing();
}

export async function followCreatedTasks(tx: Tx, projectId: string, taskIds: string[], userId: string) {
  if (!taskIds.length) return;
  await tx.insert(taskFollower).values(taskIds.map(taskId => ({ projectId, taskId, userId }))).onConflictDoNothing();
}

export async function followersOf(q: Q, taskId: string): Promise<string[]> {
  return (await q.select({ userId: taskFollower.userId }).from(taskFollower).where(eq(taskFollower.taskId, taskId))).map((r) => r.userId);
}

export interface NotifyInput {
  workspaceId: string;
  projectId: string | null;
  conversationId?: string;
  taskId: string | null;
  pageId?: string | null;
  topicId?: string | null;
  journalId?: string | null;
  messageId?: string | null;
  /** File in the filing (approval, stage C) */
  fileId?: string | null;
  /** ADR 0064: Process in the project input */
  intakeId?: string | null;
  /** ADR 0077: Decision request */
  decisionId?: string | null;
  /** ADR 0083: Use */
  shiftId?: string | null;
  /** 0.308: Vote */
  pollId?: string | null;
  /** ADR 0101: Event */
  eventId?: string | null;
  /** ADR 0220: Thread for responses by mail (note comment thread, file feedback) */
  threadId?: string | null;
  kind: NotificationKind;
  actorId: string | null;
  title: string;
  excerpt?: string | null;
  /** ADR 0217: full content for emails (text, details, files) */
  detail?: import('./schema.js').NotificationDetail | null;
  userIds: string[];
}

/** Area of the source of a notification; undefined = project level (without content, e.g. emergency access) */
async function sourceArea(q: Q, n: Pick<NotifyInput, 'taskId' | 'pageId' | 'topicId' | 'messageId' | 'fileId' | 'intakeId' | 'decisionId' | 'shiftId' | 'eventId' | 'journalId' | 'pollId'>): Promise<string | null | undefined> {
  const one = async (rows: Promise<{ a: string | null }[]>) => (await rows)[0]?.a ?? null;
  if (n.taskId) return one(q.select({ a: schema.task.areaId }).from(schema.task).where(eq(schema.task.id, n.taskId)));
  if (n.pageId) return one(q.select({ a: schema.docPage.areaId }).from(schema.docPage).where(eq(schema.docPage.id, n.pageId)));
  if (n.journalId) return one(q.select({ a: schema.journalEntry.areaId }).from(schema.journalEntry).where(eq(schema.journalEntry.id, n.journalId)));
  if (n.topicId) return one(q.select({ a: schema.talkTopic.areaId }).from(schema.talkTopic).where(eq(schema.talkTopic.id, n.topicId)));
  if (n.messageId) return null;
  if (n.intakeId) return one(q.select({ a: schema.intakeItem.areaId }).from(schema.intakeItem).where(eq(schema.intakeItem.id, n.intakeId)));
  if (n.decisionId) return one(q.select({ a: schema.decisionRequest.areaId }).from(schema.decisionRequest).where(eq(schema.decisionRequest.id, n.decisionId)));
  if (n.shiftId) return one(q.select({ a: schema.projectShift.areaId }).from(schema.projectShift).where(eq(schema.projectShift.id, n.shiftId)));
  if (n.pollId) return one(q.select({ a: schema.poll.areaId }).from(schema.poll).where(eq(schema.poll.id, n.pollId)));
  if (n.eventId) return one(q.select({ a: schema.projectEvent.areaId }).from(schema.projectEvent).where(eq(schema.projectEvent.id, n.eventId)));
  if (n.fileId)
    return one(q.select({ a: schema.folder.areaId }).from(schema.file).leftJoin(schema.folder, eq(schema.folder.id, schema.file.folderId)).where(eq(schema.file.id, n.fileId)));
  return undefined;
}

/** Same area in SQL (for filtering while reading) */
const notificationArea = sql`case
  when ${notification.journalId} is not null then (select j.area_id from journal_entry j where j.id = ${notification.journalId})
  when ${notification.taskId} is not null then (select t.area_id from task t where t.id = ${notification.taskId})
  when ${notification.pageId} is not null then (select p.area_id from doc_page p where p.id = ${notification.pageId})
  when ${notification.topicId} is not null then (select x.area_id from talk_topic x where x.id = ${notification.topicId})
  when ${notification.fileId} is not null then (select d.area_id from file f join folder d on d.id = f.folder_id where f.id = ${notification.fileId})
  when ${notification.intakeId} is not null then (select i.area_id from intake_item i where i.id = ${notification.intakeId})
  when ${notification.decisionId} is not null then (select d.area_id from decision_request d where d.id = ${notification.decisionId})
  when ${notification.shiftId} is not null then (select s.area_id from project_shift s where s.id = ${notification.shiftId})
  when ${notification.pollId} is not null then (select v.area_id from poll v where v.id = ${notification.pollId})
  when ${notification.eventId} is not null then (select e.area_id from project_event e where e.id = ${notification.eventId})
  else null end`;
const hasSource = sql`(${notification.journalId} is not null or ${notification.taskId} is not null or ${notification.pageId} is not null or ${notification.topicId} is not null or ${notification.messageId} is not null or ${notification.fileId} is not null or ${notification.intakeId} is not null or ${notification.decisionId} is not null or ${notification.shiftId} is not null or ${notification.eventId} is not null or ${notification.pollId} is not null)`;

/** ADR 0217: Limit sizes – a mail is not an archive */
function cleanDetail(d?: import('./schema.js').NotificationDetail | null) {
  if (!d) return null;
  const text = d.text?.trim().slice(0, 20_000);
  const facts = (d.facts ?? []).filter(([k, v]) => k && v).slice(0, 12).map(([k, v]) => [k.slice(0, 80), v.slice(0, 500)] as [string, string]);
  const files = (d.files ?? []).slice(0, 30).map((f) => ({ name: f.name.slice(0, 200), size: f.size ?? null }));
  return text || facts.length || files.length ? { ...(text ? { text } : {}), ...(facts.length ? { facts } : {}), ...(files.length ? { files } : {}) } : null;
}

/** ADR 0235: Information about content of hidden tools (page, file, topic/chat, journal, event) */
function toolOfNotice(n: { pageId?: string | null; fileId?: string | null; topicId?: string | null; messageId?: string | null; journalId?: string | null; eventId?: string | null; intakeId?: string | null; shiftId?: string | null; pollId?: string | null }) {
  return n.pollId ? 'polls' : n.pageId ? 'docs' : n.fileId ? 'files' : n.topicId || n.messageId ? 'talk' : n.journalId ? 'journal' : n.eventId ? 'events' : n.intakeId ? 'intake' : n.shiftId ? 'resources' : null;
}
function hiddenNoticeTools(a: Access) {
  if (!a.tools && !a.guest) return undefined;
  const parts = [
    !seesTool(a, 'docs') ? sql`${notification.pageId} is null` : undefined,
    !seesTool(a, 'files') ? sql`${notification.fileId} is null` : undefined,
    !seesTool(a, 'talk') ? sql`(${notification.topicId} is null and ${notification.messageId} is null)` : undefined,
    !seesTool(a, 'journal') ? sql`${notification.journalId} is null` : undefined,
    !seesTool(a, 'events') ? sql`${notification.eventId} is null` : undefined,
    // ADR 0237: Data Tools
    !seesData(a, 'intake') ? sql`${notification.intakeId} is null` : undefined,
    !seesTool(a, 'resources') ? sql`${notification.shiftId} is null` : undefined,
    !seesTool(a, 'polls') ? sql`${notification.pollId} is null` : undefined,
  ].filter((x) => !!x);
  return parts.length ? and(...parts) : undefined;
}

/** Notify – never the person acting, only current project members, each person at most once */
/**
 * ADR 0273: work done on behalf of an import (a whole KaBa board) sends no hints, push or mail – otherwise every
 * assignment, completion and comment of the source would reach people at once. Wrap the whole operation.
 */
const quietWork = new AsyncLocalStorage<true>();
export const withoutNotifications = <T>(fn: () => Promise<T>): Promise<T> => quietWork.run(true, fn);

export async function notify(tx: Tx, n: NotifyInput): Promise<string[]> {
  if (quietWork.getStore()) return [];
  const wanted = [...new Set(n.userIds)].filter((u) => u !== n.actorId);
  if (!wanted.length) return [];
  if (n.conversationId) {
    const ids: string[] = [], recipients: string[] = [];
    for (const userId of wanted) {
      const [allowed] = await tx.select({ id: schema.conversation.id }).from(schema.conversation).where(and(eq(schema.conversation.workspaceId, n.workspaceId), eq(schema.conversation.id, n.conversationId), visibleConversation(sql`${schema.conversation.workspaceId}`, sql`${schema.conversation.id}`, userId)));
      if (!allowed) continue;
      const prefs = (await rulesFor(tx, userId))[n.kind];
      const [row] = await tx.insert(notification).values({ workspaceId: n.workspaceId, conversationId: n.conversationId, userId, actorId: n.actorId, messageId: n.messageId, kind: n.kind, title: n.title.slice(0, 120), inbox: prefs.inbox, targetPath: `/#chat=${n.conversationId}` }).returning({ id: notification.id });
      ids.push(row!.id); recipients.push(userId); await notifyInbox(tx, userId);
    }
    await queuePush(tx, ids, recipients); return recipients;
  }
  if (!n.projectId) return [];
  // Templates (ADR 0062): Working on a template project does not trigger clues, push or mail
  const [src] = await tx.select({ template: sql<boolean>`coalesce((${schema.project.settings}->>'template')::boolean, false)` }).from(schema.project).where(eq(schema.project.id, n.projectId));
  if (src?.template) return [];
  const members = await tx
    .select({ userId: projectMember.userId, role: projectMember.role })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, n.projectId), inArray(projectMember.userId, wanted)));
  // Access area (P15): only those who are allowed to see the content will know about it
  const area = await sourceArea(tx, n);
  const to: string[] = [];
  const tool = toolOfNotice(n);
  for (const m of members) {
    if (area === undefined && !(tool && m.role === 'guest')) {
      to.push(m.userId);
      continue;
    }
    const a = await accessFor(tx, n.projectId, m.userId, m.role);
    // ADR 0235: nothing from tools that the person does not see
    if (tool && !seesTool(a, tool)) continue;
    if (area === undefined) {
      to.push(m.userId);
      continue;
    }
    // ADR 0113: Notes on tasks only when the person sees the task (if applicable, only assigned ones)
    if (n.intakeId && a.intakeOwner) {
      const [it] = await tx.select({ assigneeId: schema.intakeItem.assigneeId }).from(schema.intakeItem).where(eq(schema.intakeItem.id, n.intakeId));
      if (it?.assigneeId !== a.intakeOwner) continue;
    }
    if (n.taskId ? seesTask(a, { id: n.taskId, areaId: area }) : a.sees(area)) to.push(m.userId);
  }
  if (!to.length) return [];
  const preferences = new Map(await Promise.all(to.map(async userId => [userId, (await rulesFor(tx, userId))[n.kind]] as const)));
  const ids = await tx.insert(notification).values(
    to.map((userId) => ({
      inbox: preferences.get(userId)!.inbox,
      workspaceId: n.workspaceId,
      projectId: n.projectId,
      userId,
      taskId: n.taskId,
      pageId: n.pageId ?? null,
      topicId: n.topicId ?? null,
      journalId: n.journalId ?? null,
      messageId: n.messageId ?? null,
      fileId: n.fileId ?? null,
      intakeId: n.intakeId ?? null,
      decisionId: n.decisionId ?? null,
      shiftId: n.shiftId ?? null,
      pollId: n.pollId ?? null,
      eventId: n.eventId ?? null,
      threadId: n.threadId ?? null,
      kind: n.kind,
      actorId: n.actorId,
      title: n.title.slice(0, 500),
      excerpt: n.excerpt ? n.excerpt.slice(0, 280) : null,
      detail: cleanDetail(n.detail),
    })),
  ).returning({ id: notification.id });
  for (const u of to) await notifyInbox(tx, u);
  await queuePush(tx, ids.map((r) => r.id), to);
  return to;
}

/**
 * Only notifications from projects in which the person is (still) active member – and (P15) only to content
 * that he still sees there.
 */
export async function visible(q: Q, userId: string, inboxOnly = true) {
  const restricted = await restrictedProjects(q, userId);
  // Task-Instructions Task-accurate (P21), everything else by area
  const area = restricted.size
    ? or(
        notInArray(notification.projectId, [...restricted.keys()]),
        ...[...restricted].map(([pid, a]) =>
          and(
            eq(notification.projectId, pid),
            or(and(isNull(notification.taskId), areaCondition(a, notificationArea) ?? sql`true`), and(isNotNull(notification.taskId), taskCondition(a, notification.taskId, notificationArea) ?? sql`true`)),
            // ADR 0113: submitted tasks also disappear from old references
            hiddenNoticeTools(a),
            a.intakeOwner ? sql`(${notification.intakeId} is null or exists (select 1 from intake_item i where i.id = ${notification.intakeId} and i.assignee_id = ${a.intakeOwner}))` : undefined,
          ),
        ),
      )
    : undefined;
  return and(
    eq(notification.userId, userId),
    inboxOnly ? eq(notification.inbox, true) : undefined,
    // ADR 0375: API access leaves out workspaces that switched it off
    apiOpenWorkspace(notification.workspaceId),
    or(and(isNotNull(notification.conversationId), visibleConversation(sql`${notification.workspaceId}`, sql`${notification.conversationId}`, userId), sql`exists(select 1 from messenger_message mm where mm.workspace_id = ${notification.workspaceId} and mm.id = ${notification.messageId} and mm.deleted_at is null)`, !inboxOnly ? sql`not exists(select 1 from conversation_member mc where mc.workspace_id = ${notification.workspaceId} and mc.conversation_id = ${notification.conversationId} and mc.user_id = ${userId} and mc.muted)` : undefined), and(isNull(notification.projectId), eq(notification.kind, 'member_joined'), sql`(exists (select 1 from workspace_member wm where wm.workspace_id = ${notification.workspaceId} and wm.user_id = ${userId} and not wm.suspended and wm.role <> 'guest') or exists (select 1 from \"user\" u where u.id = ${userId} and u.is_instance_admin))`), and(
    sql`exists (select 1 from ${projectMember} pm join ${workspaceMember} wm on wm.workspace_id = ${notification.workspaceId} and wm.user_id = pm.user_id
      where pm.project_id = ${notification.projectId} and pm.user_id = ${notification.userId} and not wm.suspended)`,
    sql`exists (select 1 from project p where p.id = ${notification.projectId} and p.trashed_at is null)`,
    sql`(${notification.journalId} is null or exists(select 1 from journal_entry j where j.id = ${notification.journalId} and j.archived_at is null))`,
    area ? or(sql`not ${hasSource}`, area) : undefined)),
  );
}

/** Active member of the project (and not blocked in the workspace)? */
export async function isMember(userId: string, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(projectMember)
    .innerJoin(project, eq(project.id, projectMember.projectId))
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, project.workspaceId), eq(workspaceMember.userId, projectMember.userId)))
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId), eq(workspaceMember.suspended, false), isNull(project.trashedAt)))
    .limit(1);
  return !!row;
}

export async function unreadCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notification)
    .where(and(await visible(db, userId), isNull(notification.readAt)));
  return row?.n ?? 0;
}

const encode = (c: { t: string; i: string }) => Buffer.from(JSON.stringify(c)).toString('base64url');
function decode(s: string | undefined): { t: string; i: string } | null {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return typeof c.t === 'string' && typeof c.i === 'string' && !Number.isNaN(Date.parse(c.t)) ? c : null;
  } catch {
    return null;
  }
}

export async function list(userId: string, opts: { before?: string; limit: number }): Promise<NotificationPageDto> {
  const cur = decode(opts.before);
  const rows = await db
    .select({ n: notification, projectName: sql<string>`coalesce(${project.name}, ${schema.workspace.name})`, actorName: user.name, actorImage: user.image, actorUpdatedAt: user.updatedAt })
    .from(notification)
    .leftJoin(project, eq(project.id, notification.projectId))
    .innerJoin(schema.workspace, eq(schema.workspace.id, notification.workspaceId))
    .leftJoin(user, eq(user.id, notification.actorId))
    .where(
      and(
        await visible(db, userId),
        isNull(project.trashedAt),
        cur ? or(lt(notification.createdAt, new Date(cur.t)), and(eq(notification.createdAt, new Date(cur.t)), lt(notification.id, cur.i))) : undefined,
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  const last = page.at(-1);
  // Briefing AF25: Status of the task now – only then offer a direct action (done/deleted: not obsolete)
  const taskIds = [...new Set(page.map((r) => r.n.taskId).filter((x): x is string => !!x))];
  const tasks = taskIds.length
    ? await db.select({ id: schema.task.id, completedAt: schema.task.completedAt, archivedAt: schema.task.archivedAt }).from(schema.task).where(inArray(schema.task.id, taskIds))
    : [];
  const taskById = new Map(tasks.map((x) => [x.id, x]));
  const restricted = taskIds.length ? await restrictedProjects(db, userId) : new Map();
  const taskState = (r: (typeof page)[number]['n']): NotificationDto['task'] => {
    const x = r.taskId ? taskById.get(r.taskId) : undefined;
    if (!x || x.archivedAt) return null;
    const a = r.projectId ? restricted.get(r.projectId) : undefined;
    const stage = stageOf(a);
    return { open: !x.completedAt, canComplete: (stage === 'edit' || stage === 'execute') && !x.completedAt };
  };
  return {
    items: page.map(
      (r): NotificationDto => ({
        id: r.n.id,
        kind: r.n.kind as NotificationKind,
        projectId: r.n.projectId ?? '',
        targetPath: r.n.targetPath,
        projectName: r.projectName,
        taskId: r.n.taskId,
        pageId: r.n.pageId,
        topicId: r.n.topicId,
        journalId: r.n.journalId,
        messageId: r.n.messageId,
        fileId: r.n.fileId,
        intakeId: r.n.intakeId,
        decisionId: r.n.decisionId,
        shiftId: r.n.shiftId,
        pollId: r.n.pollId,
        eventId: r.n.eventId,
        title: r.n.title,
        excerpt: r.n.excerpt,
        actorId: r.n.actorId,
        actorName: r.actorName,
        actorImage: r.n.projectId ? memberAvatarUrl(r.n.projectId, r.n.actorId, r.actorImage, r.actorUpdatedAt) : null,
        createdAt: r.n.createdAt.toISOString(),
        readAt: r.n.readAt?.toISOString() ?? null,
        task: taskState(r.n),
      }),
    ),
    unread: await unreadCount(userId),
    next: rows.length > opts.limit && last ? encode({ t: last.n.createdAt.toISOString(), i: last.n.id }) : null,
  };
}

export async function markRead(actor: SessionUser, input: { opId: string; ids?: string[]; all?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<{ unread: number }>({ scope: 'instance', actorId: actor.id, opId, kind: 'notification.read', request }, 200, async (tx) => {
    const where = input.all ? eq(notification.inbox, true) : inArray(notification.id, input.ids?.length ? input.ids : ['00000000-0000-0000-0000-000000000000']);
    await tx
      .update(notification)
      .set({ readAt: new Date() })
      .where(and(eq(notification.userId, actor.id), isNull(notification.readAt), where));
    await notifyInbox(tx, actor.id);
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(notification)
      .where(and(await visible(tx, actor.id), isNull(notification.readAt)));
    return { unread: row?.n ?? 0 };
  });
}

/** Reading without reply content: tasks the person is following (for detail view) */
export async function followState(q: Q, taskId: string, userId: string): Promise<FollowDto> {
  const rows = await q.select({ userId: taskFollower.userId }).from(taskFollower).where(eq(taskFollower.taskId, taskId));
  return { following: rows.some((r) => r.userId === userId), count: rows.length };
}

export async function setFollow(actor: SessionUser, ctx: { workspaceId: string; projectId: string }, taskId: string, input: { opId: string; on: boolean }) {
  const { opId, ...request } = input;
  return runOperation<FollowDto>({ scope: ctx.workspaceId, actorId: actor.id, opId, kind: 'task.follow', request: { taskId, ...request } }, 200, async (tx) => {
    if (input.on) await follow(tx, ctx.projectId, taskId, [actor.id]);
    else await tx.delete(taskFollower).where(and(eq(taskFollower.taskId, taskId), eq(taskFollower.userId, actor.id)));
    return followState(tx, taskId, actor.id);
  });
}
