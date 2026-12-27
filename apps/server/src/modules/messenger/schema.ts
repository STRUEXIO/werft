import { sql } from 'drizzle-orm';
import { boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AssistantSourceDto, ChatContactScope, ChatStatus } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { workspace } from '../workspaces/schema.js';

export const chatAccess = pgTable('chat_access', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  mode: text('mode').$type<ChatContactScope>().notNull().default('default'),
  userIds: jsonb('user_ids').$type<string[]>().notNull().default([]),
  teamIds: jsonb('team_ids').$type<string[]>().notNull().default([]),
  version: integer('version').notNull().default(1),
}, t => [primaryKey({ columns: [t.workspaceId, t.userId] })]);

export const chatProfile = pgTable('chat_profile', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').$type<ChatStatus>().notNull().default('available'),
  /** ADR 0364: Read status and “writes...” share (mutual: who does not share, does not see it) */
  receipts: boolean('receipts').notNull().default(true),
  version: integer('version').notNull().default(1),
});

export const conversation = pgTable('conversation', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspace.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'direct' | 'group'>().notNull(), name: text('name'),
  directKey: text('direct_key'), ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
  lastSeq: integer('last_seq').notNull().default(0), version: integer('version').notNull().default(1),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, t => [uniqueIndex('conversation_workspace_id').on(t.workspaceId, t.id), uniqueIndex('conversation_direct').on(t.workspaceId, t.directKey).where(sql`direct_key is not null`)]);

export const conversationMember = pgTable('conversation_member', {
  workspaceId: uuid('workspace_id').notNull(), conversationId: uuid('conversation_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  readSeq: integer('read_seq').notNull().default(0),
  pinned: boolean('pinned').notNull().default(false), muted: boolean('muted').notNull().default(false), archived: boolean('archived').notNull().default(false),
  joinedAt: ts('joined_at').notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.conversationId, t.userId] }), index('conversation_member_user').on(t.userId, t.workspaceId), foreignKey({ columns: [t.workspaceId, t.conversationId], foreignColumns: [conversation.workspaceId, conversation.id] }).onDelete('cascade')]);

export const messengerMessage = pgTable('messenger_message', {
  id: uuid('id').primaryKey(), workspaceId: uuid('workspace_id').notNull(), conversationId: uuid('conversation_id').notNull(),
  seq: integer('seq').notNull(), authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
  body: text('body').notNull(), replyToId: uuid('reply_to_id'), version: integer('version').notNull().default(1),
  agentName: text('agent_name'),
  agentId: uuid('agent_id'),
  agentJob: uuid('agent_job'),
  agentState: text('agent_state').$type<'queued' | 'running' | 'answered' | 'failed'>(),
  agentDeadline: ts('agent_deadline'),
  groupVersion: integer('group_version'),
  /** ADR 0323: answer of the AI assistant („@KI“) – author is empty, `askedBy` the asking person, sources visible to all */
  bot: text('bot').$type<'assistant'>(), sources: jsonb('sources').$type<AssistantSourceDto[]>(), askedBy: text('asked_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(), editedAt: ts('edited_at'), deletedAt: ts('deleted_at'),
}, t => [
  index('messenger_agent_queue').on(t.agentId, t.agentState, t.createdAt).where(sql`${t.agentId} is not null`),
  uniqueIndex('messenger_agent_job').on(t.agentJob).where(sql`${t.agentJob} is not null`),
  uniqueIndex('messenger_message_seq').on(t.conversationId, t.seq), index('messenger_message_workspace').on(t.workspaceId, t.conversationId), foreignKey({ columns: [t.workspaceId, t.conversationId], foreignColumns: [conversation.workspaceId, conversation.id] }).onDelete('cascade')]);

export const messengerAttachment = pgTable('messenger_attachment', {
  id: uuid('id').primaryKey(), workspaceId: uuid('workspace_id').notNull(), conversationId: uuid('conversation_id').notNull(),
  messageId: uuid('message_id').references(() => messengerMessage.id, { onDelete: 'cascade' }),
  uploaderId: text('uploader_id').references(() => user.id, { onDelete: 'set null' }),
  name: text('name').notNull(), mime: text('mime').notNull(), size: integer('size').notNull(), storageKey: text('storage_key').notNull(), sha256: text('sha256').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [index('messenger_attachment_message').on(t.workspaceId, t.conversationId, t.messageId), foreignKey({ columns: [t.workspaceId, t.conversationId], foreignColumns: [conversation.workspaceId, conversation.id] }).onDelete('cascade')]);

export const messengerReaction = pgTable('messenger_reaction', {
  messageId: uuid('message_id').notNull().references(() => messengerMessage.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }), emoji: text('emoji').notNull(),
}, t => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]);
