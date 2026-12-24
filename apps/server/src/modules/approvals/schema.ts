import { sql } from 'drizzle-orm';
import { date, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Approval (Audit 0.36 Stage C, ADR 0035): one person asks another to take a result in a fixed version. Aim is
 * a task, note or file (`target_kind`/`target_id`, without foreign key – the contents may be in the trash, the
 * approval remains as proof).
 */
export const approval = pgTable(
  'approval',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    targetKind: text('target_kind').$type<'task' | 'page' | 'file'>().notNull(),
    targetId: uuid('target_id').notNull(),
    title: text('title').notNull(),
    versionId: uuid('version_id'),
    versionNumber: integer('version_number'),
    requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
    approverId: text('approver_id').references(() => user.id, { onDelete: 'set null' }),
    message: text('message'),
    dueDate: date('due_date', { mode: 'string' }),
    state: text('state').$type<'pending' | 'approved' | 'changes' | 'withdrawn'>().notNull().default('pending'),
    decidedAt: ts('decided_at'),
    comment: text('comment'),
    createdAt: ts('created_at').notNull().defaultNow(),
    /** ADR 0086: Part of a approval to service procedure */
    runId: uuid('run_id'),
    stepIndex: integer('step_index'),
  },
  (t) => [
    // one request per person and level of a run, as long as open (successor level idempotent)
    uniqueIndex('approval_run_step_approver_idx').on(t.runId, t.stepIndex, t.approverId).where(sql`${t.runId} is not null and ${t.state} = 'pending'`),
    index('approval_target_idx').on(t.targetId, t.createdAt),
    index('approval_project_state_idx').on(t.projectId, t.state),
    index('approval_approver_idx').on(t.approverId, t.state),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * approval process (G10), ADR 0086: Run over ordered steps on a fixed version`steps`Name, mode, intended
 * persons; states result from the approvals of the stage.
 */
export const approvalRun = pgTable(
  'approval_run',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    targetKind: text('target_kind').$type<'task' | 'page' | 'file'>().notNull(),
    targetId: uuid('target_id').notNull(),
    title: text('title').notNull(),
    versionId: uuid('version_id'),
    versionNumber: integer('version_number'),
    steps: jsonb('steps').$type<{ name: string; mode: 'all' | 'any'; approverIds: string[]; state: 'waiting' | 'active' | 'approved' | 'changes' | 'stopped' }[]>().notNull(),
    currentStep: integer('current_step').notNull().default(0),
    state: text('state').$type<'running' | 'approved' | 'changes' | 'withdrawn'>().notNull().default('running'),
    message: text('message'),
    dueDate: date('due_date', { mode: 'string' }),
    followUp: text('follow_up'),
    followTaskId: uuid('follow_task_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('approval_run_target_idx').on(t.targetId, t.createdAt),
    // maximum one ongoing procedure per content (including simultaneous start)
    uniqueIndex('approval_run_running_idx').on(t.targetId).where(sql`${t.state} = 'running'`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
