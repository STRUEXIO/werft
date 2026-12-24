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
 * ADR 0217: Was eine Benachrichtigungs-Mail zeigt – Stand beim Auslösen. `text` = voller Inhalt (Kommentar, Beitrag,
 * Beschreibung; Erwähnungen als Namen), `facts` = Angaben wie Termin, Liste, Fassung, `files` = Dateinamen.
 */
export interface NotificationDetail {
  text?: string;
  facts?: [string, string][];
  files?: { name: string; size?: number | null }[];
}

/** Wer einer Aufgabe folgt, erfährt von Kommentaren und vom Erledigen (Paket P6) */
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
 * Persönlicher Eingang. Titel und Auszug sind Schnappschüsse; gelesen wird nur, was die Person im Projekt noch
 * sehen darf (Prüfung beim Lesen, nicht beim Schreiben).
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
    /** Seite (Notizen, P12) – Benachrichtigungen zu Kommentaren in Dokumenten */
    pageId: uuid('page_id'),
    /** Gespräche (P13): Thema bzw. Chat-Nachricht */
    topicId: uuid('topic_id'),
    journalId: uuid('journal_id'),
    messageId: uuid('message_id'),
    /** Datei in der Ablage (Abnahme, Etappe C) */
    fileId: uuid('file_id'),
    /** ADR 0064: Vorgang im Projekteingang */
    intakeId: uuid('intake_id'),
    /** ADR 0077: Entscheidungsanfrage */
    decisionId: uuid('decision_id'),
    /** ADR 0083: Einsatz (Zuteilung) */
    shiftId: uuid('shift_id'),
    /** ADR 0101: Termin (Einladung zur Beteiligung) */
    eventId: uuid('event_id'),
    /** 0.308: Abstimmung (Erinnerung vor Fristende) – verschwindet mit der Abstimmung */
    pollId: uuid('poll_id').references(() => poll.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    excerpt: text('excerpt'),
    /** ADR 0220: Gesprächsfaden, zu dem eine Antwort gehört (Notizkommentar: Thread, Datei-Rückmeldung: Rückmeldung) */
    threadId: uuid('thread_id'),
    /** ADR 0217: Inhalt zum Zeitpunkt des Hinweises für E-Mails (voller Text, Angaben, Dateinamen) */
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
 * Wie eine Person benachrichtigt werden will (P23). Ohne Zeile gelten die Vorgaben (täglich, Push: alles).
 * `lastDigestAt` merkt, bis wann die Zusammenfassung schon verschickt ist.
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
  /** ADR 0219: zuletzt von einer Instanz-Admin eingestellt (wird beim eigenen Speichern gelöscht) */
  adminSetAt: ts('admin_set_at'),
  adminSetBy: text('admin_set_by').references(() => user.id, { onDelete: 'set null' }),
  version: integer('version').notNull().default(1),
});

export const notifyDefaults = pgTable('notify_defaults', {
  id: text('id').primaryKey(),
  rules: jsonb('rules').$type<NotifyRules>().notNull(),
  version: integer('version').notNull().default(1),
});

/** Ein Gerät, das Push empfängt (Web Push, P23). Der Endpunkt ist geheim und wird nie ausgeliefert. */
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

/** „Später erinnern“ (P23): persönlich, je Person und Aufgabe höchstens eine offene Erinnerung */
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
 * ADR 0218: Antworten per Mail auf eine Benachrichtigung. Das Token steht in der Antwortadresse (`<lokal>+<token>@…`)
 * genau einer Mail an genau eine Person; es gilt nur für diese Person und dieses Ziel und läuft ab.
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
    /** task = Kommentar, topic = Antwort im Thema, chat = Projektchat, page/file/journal = Kommentar (ADR 0220) */
    kind: text('kind').notNull(),
    targetId: uuid('target_id'),
    /** ADR 0220: Faden (Notizkommentar-Thread, Datei-Rückmeldung) */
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
