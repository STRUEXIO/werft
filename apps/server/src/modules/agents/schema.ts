import { user } from '../../platform/db/authSchema.js';
import type { AgentScheduleRule } from '@werft/domain';
import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { AgentFailure, AgentIcon, AgentState } from '@werft/contracts';
import { ts } from '../../platform/db/types.js';
import { workspace } from '../workspaces/schema.js';
import { project } from '../projects/schema.js';
import { task } from '../tasks/schema.js';

export const agentWorkspace = pgTable('agent_workspace', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspace.id, { onDelete: 'cascade' }),
});

// API agents pin a non-secret endpoint fingerprint and never receive device credentials.
export const agent = pgTable(
  'agent',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    role: text('role').notNull().default(''),
    icon: text('icon').$type<AgentIcon>().notNull().default('bot'),
    dailyLimit: integer('daily_limit'),
    leadOnly: boolean('lead_only').notNull().default(false),
    ruleRevision: uuid('rule_revision'),
    startOnAssign: boolean('start_on_assign').notNull().default(false),
    apiTarget: text('api_target'),
    instructions: text('instructions'),
    codeHash: text('code_hash').unique(),
    expires: ts('expires').notNull(),
    device: text('device'),
    credential: text('credential').unique(),
    confirmed: ts('confirmed'),
    revoked: ts('revoked'),
    heartbeat: ts('heartbeat'),
    chatHeartbeat: ts('chat_heartbeat'),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] })
      .onDelete('cascade')
      .onUpdate('cascade'),
    uniqueIndex('agent_project_id').on(t.workspaceId, t.projectId, t.id),
  ]
);

export const agentRun = pgTable(
  'agent_run',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    requestedBy: text('requested_by').notNull(),
    version: integer('version').notNull(),
    state: text('state').$type<AgentState>().notNull(),
    scheduled: boolean('scheduled').notNull().default(false),
    automatic: boolean('automatic').notNull().default(false),
    attempt: integer('attempt').notNull().default(0),
    lease: ts('lease'),
    question: text('question'),
    answer: text('answer'),
    sourceId: uuid('source_id'),
    sourceVersion: integer('source_version'),
    feedback: text('feedback'),
    failure: text('failure').$type<AgentFailure>(),
    draftId: uuid('draft_id'),
    commentId: uuid('comment_id'),
    attachmentId: uuid('attachment_id'),
    documentId: uuid('document_id'),
    digest: text('digest'),
    privateBody: text('private_body'),
    created: ts('created').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.projectId, t.agentId], foreignColumns: [agent.workspaceId, agent.projectId, agent.id] })
      .onDelete('cascade')
      .onUpdate('cascade'),
    foreignKey({ columns: [t.taskId], foreignColumns: [task.id] }).onDelete('cascade'),
    uniqueIndex('agent_active_task')
      .on(t.projectId, t.taskId)
      .where(sql`${t.state} in ('queued','running','waiting','review')`),
    uniqueIndex('agent_source_once').on(t.sourceId,t.sourceVersion),
    index('agent_work').on(t.agentId, t.state, t.created),
  ]
);

// A task can retain one preferred agent across runs without creating a user account.
export const taskAgent = pgTable(
  'task_agent',
  {
    taskId: uuid('task_id')
      .primaryKey()
      .references(() => task.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    schedule: jsonb('schedule').$type<AgentScheduleRule>(),
    nextStart: ts('next_start'),
    scheduledBy: text('scheduled_by'),
    skipped: boolean('skipped').notNull().default(false),
    revision: uuid('revision').notNull().defaultRandom(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.projectId, t.agentId], foreignColumns: [agent.workspaceId, agent.projectId, agent.id] }).onDelete(
      'cascade'
    ),
    index('task_agent_due_idx').on(t.nextStart).where(sql`${t.nextStart} is not null`),
    index('task_agent_agent_idx').on(t.agentId),
  ]
);

// Keep consumption separate from task contents and from the bounded run history.
export const agentUsage = pgTable(
  'agent_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    agentId: uuid('agent_id'),
    channel: text('channel').$type<'api' | 'codex' | 'runner'>().notNull(),
    model: text('model'),
    provider: text('provider'),
    target: text('target'),
    automatic: boolean('automatic').notNull().default(false),
    revision: boolean('revision').notNull(),
    input: integer('input'),
    output: integer('output'),
    created: ts('created').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] })
      .onDelete('cascade')
      .onUpdate('cascade'),
    index('agent_usage_project_time').on(t.workspaceId, t.projectId, t.created),
  ]
);

export const agentChat = pgTable('agent_chat', {
  id: uuid('id').primaryKey().defaultRandom(),
  agentId: uuid('agent_id').notNull().references(() => agent.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  question: text('question').notNull(),
  taskId: uuid('task_id'),
  answer: text('answer'),
  state: text('state').$type<'queued' | 'running' | 'answered' | 'failed'>().notNull(),
  created: ts('created').notNull().defaultNow(),
  deadline: ts('deadline').notNull(),
}, t => [index('agent_chat_thread').on(t.agentId, t.userId, t.created),
  index('agent_chat_queue').on(t.agentId, t.state, t.created)]);
