import { sql } from 'drizzle-orm';
import { date, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Abnahme (Audit 0.36 Etappe C, ADR 0035): eine Person bittet eine andere, ein Ergebnis in einer festen Fassung
 * abzunehmen. Ziel ist eine Aufgabe, Notiz oder Datei (`target_kind`/`target_id`, ohne Fremdschlüssel – der Inhalt
 * darf in den Papierkorb, die Abnahme bleibt als Nachweis). Titel und Fassung sind Schnappschüsse. Entschieden wird
 * genau einmal; eine neue Runde ist eine neue Zeile.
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
    /** ADR 0086: Teil eines Freigabeverfahrens */
    runId: uuid('run_id'),
    stepIndex: integer('step_index'),
  },
  (t) => [
    // eine Anfrage je Person und Stufe eines Laufs, solange offen (Nachfolgestufe idempotent)
    uniqueIndex('approval_run_step_approver_idx').on(t.runId, t.stepIndex, t.approverId).where(sql`${t.runId} is not null and ${t.state} = 'pending'`),
    index('approval_target_idx').on(t.targetId, t.createdAt),
    index('approval_project_state_idx').on(t.projectId, t.state),
    index('approval_approver_idx').on(t.approverId, t.state),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Freigabeverfahren (G10, ADR 0086): Lauf über geordnete Stufen auf einer festen Fassung. Die Stufen stehen als
 * Plan im Lauf (`steps`: Name, Modus, vorgesehene Personen); Zustände ergeben sich aus den Abnahmen der Stufe.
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
    // höchstens ein laufendes Verfahren je Inhalt (auch bei gleichzeitigem Start)
    uniqueIndex('approval_run_running_idx').on(t.targetId).where(sql`${t.state} = 'running'`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);
