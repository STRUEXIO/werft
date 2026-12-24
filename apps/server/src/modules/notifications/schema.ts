import { sql } from 'drizzle-orm';
import { boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { NotifyOverrides, NotifyRules } from '@werft/contracts';
import { workspace } from '../workspaces/schema.js';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';
import { poll } from '../polls/schema.js';

/**
 * ADR 0217: What a notification mail shows – status when triggered. `text` = full content (comment, post,
 * description; mentions as names), `facts` = date, list, version, `files` = file names.
 */
export interface NotificationDetail {
  text?: string;
  facts?: [string, string][];
  files?: { name: string; size?: number | null }[];
}

/** Who follows a task, learns from comments and from the completion (package P6) */
export const taskFollower = pgTable(
  'task_follower',
  {
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.userId] }),
    index('task_follower_user_idx').on(t.userId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * The title and the excerpt are snapshots; only what the person in the project is allowed to see is read (exam
 * while reading, not writing).
 */
export const notification = pgTable(
  'notification',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id'),
    conversationId: uuid('conversation_id'),
    targetPath: text('target_path'),
    inbox: boolean('inbox').notNull().default(true),
    instantMailQueuedAt: ts('instant_mail_queued_at'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id'),
    /** Page (Notes, P12) – Notifications for comments in documents */
    pageId: uuid('page_id'),
    /** Conversations (P13): topic or chat message */
    topicId: uuid('topic_id'),
    journalId: uuid('journal_id'),
    messageId: uuid('message_id'),
    /** File in the filing (approval, stage C) */
    fileId: uuid('file_id'),
    /** ADR 0064: Process in the project input */
    intakeId: uuid('intake_id'),
    /** ADR 0077: Decision request */
    decisionId: uuid('decision_id'),
    /** ADR 0083: Operation (allotment) */
    shiftId: uuid('shift_id'),
    /** ADR 0101: Date (invitation to participate) */
    eventId: uuid('event_id'),
    /** 0.308: Vote (reminder before deadline) – disappears with the vote */
    pollId: uuid('poll_id').references(() => poll.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    excerpt: text('excerpt'),
    /** ADR 0220: conversation thread that includes a response (note comment: thread, file feedback: feedback) */
    threadId: uuid('thread_id'),
    /** ADR 0217: Content at the time of notification for emails (full text, details, file names) */
    detail: jsonb('detail').$type<NotificationDetail>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    readAt: ts('read_at'),
  },
  (t) => [
    index('notification_user_idx').on(t.userId, t.createdAt, t.id),
    index('notification_unread_idx').on(t.userId).where(sql`read_at is null`),
    index('notification_poll_idx').on(t.pollId).where(sql`poll_id is not null`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * How a person wants to be notified (P23). Without a line, the specifications apply (daily, push: everything).
 * `lastDigestAt` notes until when the summary has already been sent.
 */
export const notifyPref = pgTable('notify_pref', {
  overrides: jsonb('overrides').$type<NotifyOverrides>().notNull().default({}),
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  /** off | daily | weekly */
  digest: text('digest').notNull().default('daily'),
  /** all | important | off */
  push: text('push').notNull().default('all'),
  lastDigestAt: ts('last_digest_at'),
  /** ADR 0219: last set by an instance admin (is deleted when you save it) */
  adminSetAt: ts('admin_set_at'),
  adminSetBy: text('admin_set_by').references(() => user.id, { onDelete: 'set null' }),
  version: integer('version').notNull().default(1),
});

export const notifyDefaults = pgTable('notify_defaults', {
  id: text('id').primaryKey(),
  rules: jsonb('rules').$type<NotifyRules>().notNull(),
  version: integer('version').notNull().default(1),
});

/** A device that receives push (Web Push, P23).The endpoint is secret and never ships. */
export const pushSubscription = pgTable(
  'push_subscription',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    label: text('label').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [uniqueIndex('push_subscription_endpoint_idx').on(t.endpoint), index('push_subscription_user_idx').on(t.userId)],
);

/** ‘Remember later’ (P23): personal, per person and task, at most one open memory */
export const reminder = pgTable(
  'reminder',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    remindAt: ts('remind_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    doneAt: ts('done_at'),
  },
  (t) => [
    uniqueIndex('reminder_open_idx').on(t.taskId, t.userId).where(sql`done_at is null`),
    index('reminder_due_idx').on(t.remindAt).where(sql`done_at is null`),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0218: Responses by e-mail to a notification. the token is in the reply address ()`<lokal>+<token>@…`
 * exactly one mail to exactly one person; it applies only to that person and that destination and expires.
 */
export const mailReply = pgTable(
  'mail_reply',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    /** task = comment, topic = answer in the topic, chat = project chat, page/file/journal = comment (ADR 0220) */
    kind: text('kind').notNull(),
    targetId: uuid('target_id'),
    /** ADR 0220: Thread (Note comment thread, file feedback) */
    threadId: uuid('thread_id'),
    notificationId: uuid('notification_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    index('mail_reply_expires_idx').on(t.expiresAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
