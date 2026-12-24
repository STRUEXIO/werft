import type { AiActionDto, AssistantSourceDto } from '@werft/contracts';
import { bigint, boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import type { DescriptionNode } from '@werft/domain';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { area } from '../areas/schema.js';

/**
 * Gespräche (Paket P13): Diskussionen (Thema mit Antworten) und Projektchat. Alle Texte sind autorengebunden
 * (ADR 0015): bearbeiten und löschen nur die Autorin oder die Projektleitung. Klartext mit Erwähnungen `<@id>`.
 * IDs entstehen im Browser (sofort sichtbar, auch offline). Gelöscht = ausgeblendet.
 */
export const talkTopic = pgTable(
  'talk_topic',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    bodyDoc: jsonb('body_doc').$type<DescriptionNode>(),
    mentions: text('mentions').array().notNull().default([]),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    replyCount: integer('reply_count').notNull().default(0),
    lastActivityAt: ts('last_activity_at').notNull().defaultNow(),
    lastAuthorId: text('last_author_id').references(() => user.id, { onDelete: 'set null' }),
    resolvedAt: ts('resolved_at'),
    resolvedBy: text('resolved_by').references(() => user.id, { onDelete: 'set null' }),
    taskId: uuid('task_id'),
    /** Audit 0.36 F09: hier ist eine Entscheidung nötig (offen, bis eine festgehalten ist) */
    decisionNeeded: boolean('decision_needed').notNull().default(false),
    /** Bereich (P14), null = Allgemein */
    areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('talk_topic_project_idx').on(t.projectId, t.id),
    index('talk_topic_list_idx').on(t.projectId, t.lastActivityAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const talkPost = pgTable(
  'talk_post',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    topicId: uuid('topic_id')
      .notNull()
      .references(() => talkTopic.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    bodyDoc: jsonb('body_doc').$type<DescriptionNode>(),
    mentions: text('mentions').array().notNull().default([]),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    taskId: uuid('task_id'),
    /** ADR 0327: answer of the AI assistant */
    bot: text('bot').$type<'assistant'>(),
    sources: jsonb('sources').$type<AssistantSourceDto[]>(),
    askedBy: text('asked_by').references(() => user.id, { onDelete: 'set null' }),
    questionId: uuid('question_id'),
    actions: jsonb('actions').$type<AiActionDto[]>(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('talk_post_topic_idx').on(t.topicId, t.createdAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const talkMessage = pgTable(
  'talk_message',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    body: text('body').notNull(),
    mentions: text('mentions').array().notNull().default([]),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    taskId: uuid('task_id'),
    /** ADR 0327: answer of the AI assistant */
    bot: text('bot').$type<'assistant'>(),
    sources: jsonb('sources').$type<AssistantSourceDto[]>(),
    askedBy: text('asked_by').references(() => user.id, { onDelete: 'set null' }),
    questionId: uuid('question_id'),
    actions: jsonb('actions').$type<AiActionDto[]>(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('talk_message_chat_idx').on(t.projectId, t.createdAt, t.id),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Bis zum Absenden privat; danach gelten stets die aktuellen Rechte des Beitrags. */
export const talkAttachment = pgTable('talk_attachment', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(), projectId: uuid('project_id').notNull(),
  uploaderId: text('uploader_id').references(() => user.id, { onDelete: 'set null' }),
  targetId: uuid('target_id'), targetKind: text('target_kind').$type<'topic' | 'post' | 'message' | 'journal'>(),
  name: text('name').notNull(), mime: text('mime').notNull(), size: bigint('size', { mode: 'number' }).notNull(),
  storageKey: text('storage_key').notNull(), sha256: text('sha256').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(), deletedAt: ts('deleted_at'),
}, t => [index('talk_attachment_target_idx').on(t.projectId, t.targetId),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')]);

/** Reaktionen an Thema, Antwort oder Nachricht (IDs sind über alle drei eindeutig) */
export const talkReaction = pgTable(
  'talk_reaction',
  {
    targetId: uuid('target_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.targetId, t.userId, t.emoji] })],
);

/** Mein Stand je Projekt: Benachrichtigungsstufe und bis wohin der Chat gelesen ist */
export const talkSetting = pgTable(
  'talk_setting',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    level: text('level').$type<'all' | 'mentions' | 'mute'>().notNull().default('all'),
    chatReadAt: ts('chat_read_at'),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/** Bis wann ich ein Thema gelesen habe („neu“ in der Liste und Linie im Thema) */
export const talkTopicRead = pgTable(
  'talk_topic_read',
  {
    topicId: uuid('topic_id')
      .notNull()
      .references(() => talkTopic.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    readAt: ts('read_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.topicId, t.userId] })],
);

/**
 * Audit 0.36 F09: festgehaltene Entscheidung eines Themas. Nur anfügen, nie ändern – eine spätere Entscheidung löst
 * die frühere ab, überschreibt sie aber nicht. Bezug auf eine Notiz oder Datei samt fester Fassung (Snapshot von
 * Titel und Nummer, damit der Bezug auch nach Umbenennen verständlich bleibt).
 */
export const talkDecision = pgTable(
  'talk_decision',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    topicId: uuid('topic_id')
      .notNull()
      .references(() => talkTopic.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    decidedBy: text('decided_by').references(() => user.id, { onDelete: 'set null' }),
    refKind: text('ref_kind').$type<'page' | 'file'>(),
    refId: uuid('ref_id'),
    refTitle: text('ref_title'),
    refVersionId: uuid('ref_version_id'),
    refVersionNumber: integer('ref_version_number'),
    taskId: uuid('task_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('talk_decision_topic_idx').on(t.topicId, t.createdAt),
    index('talk_decision_ref_idx').on(t.refId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Briefing „Arbeitsfreude“ AF24: Ergebnis eines Themas – eine eindeutige aktuelle Darstellung (die jüngste Zeile;
 * `cleared` = zurückgenommen). Nur anfügen, nie ändern: so ist jede Änderung nachvollziehbar. Bezieht es sich auf eine
 * Antwort, wird deren Text als Stand gespeichert (kein mitwandernder Text); spätere Änderungen der Antwort werden beim
 * Lesen erkannt.
 */
export const talkResult = pgTable(
  'talk_result',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    topicId: uuid('topic_id')
      .notNull()
      .references(() => talkTopic.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    postId: uuid('post_id'),
    cleared: boolean('cleared').notNull().default(false),
    setBy: text('set_by').references(() => user.id, { onDelete: 'set null' }),
    setAt: ts('set_at').notNull().defaultNow(),
  },
  (t) => [
    index('talk_result_topic_idx').on(t.topicId, t.setAt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
