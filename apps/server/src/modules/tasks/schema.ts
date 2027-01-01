import type { DescriptionNode } from '@werft/domain';
import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { ProjectDisplayDto } from '@werft/contracts';
import type { Repeat, StatusCategory } from '@werft/domain';
import { user } from '../../platform/db/authSchema.js';
import { positionText, positionTextNull, ts } from '../../platform/db/types.js';
import { project, projectMember } from '../projects/schema.js';
import { area } from '../areas/schema.js';

/**
 * Task model (ADR 0006): Each task belongs to exactly one project and one list. `area_id` is prepared for areas
 * (level 2) and remains empty until then. Composite foreign keys force the list, status and parent task to be
 * in the same project.
 */
export const taskList = pgTable(
  'task_list',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Range (P14), zero = General */
    areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
    /** zero = automatically created first list (Rule R6) */
    name: text('name'),
    color: text('color'),
    icon: text('icon').$type<import('@werft/domain').SymbolId>(),
    /** null = project specification; own columns belong to this list. */
    ownWorkflow: boolean('own_workflow').notNull().default(false),
    display: jsonb('display').$type<ProjectDisplayDto | null>(),
    position: positionText('position').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    archivedAt: ts('archived_at'),
  },
  (t) => [
    uniqueIndex('task_list_project_id_idx').on(t.projectId, t.id),
    index('task_list_project_pos_idx').on(t.projectId, t.position),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const taskStatus = pgTable(
  'task_status',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    listId: uuid('list_id'),
    name: text('name').notNull(),
    category: text('category').$type<StatusCategory>().notNull(),
    position: positionText('position').notNull(),
    color: text('color'),
    icon: text('icon').$type<import('@werft/domain').SymbolId>(),
    /** Indication limit of open cards (P9) */
    wipLimit: integer('wip_limit'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('task_status_project_id_idx').on(t.projectId, t.id),
    foreignKey({ columns: [t.projectId, t.listId], foreignColumns: [taskList.projectId, taskList.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Sections within a list (package P8): headings under which tasks are grouped. appear only when someone creates
 * one (rule R2). Resolve = tasks remain, then without section.
 */
export const section = pgTable(
  'section',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    listId: uuid('list_id').notNull(),
    name: text('name').notNull(),
    position: positionText('position').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('section_list_id_idx').on(t.listId, t.id),
    index('section_project_idx').on(t.projectId),
    foreignKey({ columns: [t.projectId, t.listId], foreignColumns: [taskList.projectId, taskList.id] }).onDelete('cascade'),
  ],
);

/** W03: Title image of a task – `key` is the derived preview image in file storage */
export interface TaskCover {
  fileId: string;
  key: string;
  /** vertical image section in percent (0 = top, 100 = bottom) */
  y: number;
  alt: string;
  /** Aspect ratio of the thumbnail (width/height) */
  ratio: number;
  /** Type of thumbnail */
  mime?: string;
  at: string;
}

/** ADR 0114: Linking the maturity to the beginning of an event (`offset` < 0 = before) */
export interface TaskEventBinding {
  eventId: string;
  offset: number;
  unit: 'days' | 'workdays';
}

export interface TaskAnchorRule {
  due?: { anchor: string; offset: number; unit: 'days' | 'workdays' };
  start?: { anchor: string; offset: number; unit: 'days' | 'workdays' };
}

export const task = pgTable(
  'task',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** P25: running number in the project – the trigger gives `task_number` (migration 0021), never set itself */
    number: integer('number').notNull().default(0),
    listId: uuid('list_id').notNull(),
    areaId: uuid('area_id'),
    /** Section in the list (P8); zero = without section */
    sectionId: uuid('section_id'),
    parentId: uuid('parent_id'),
    title: text('title').notNull(),
    description: text('description'),
    descriptionDoc: jsonb('description_doc').$type<DescriptionNode>(),
    statusId: uuid('status_id').notNull(),
    completionMove: jsonb("completion_move").$type<{ from: string; to: string; version: number }>(),
    completedAt: ts('completed_at'),
    startDate: date('start_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    /** ADR 0370: optional time HH:MM at maturity (project time zone) */
    dueTime: text('due_time'),
    priority: smallint('priority'),
    /** P19: Milestone; repetition (when doing the next task) */
    milestone: boolean('milestone').notNull().default(false),
    repeat: jsonb('repeat').$type<Repeat>(),
    /** the next repetition already exists (this task is progress of the series) */
    repeatSpawned: boolean('repeat_spawned').notNull().default(false),
    /** Briefing “Joy of Work” AF12: from which completed task this repetition arose (for undoing) */
    spawnedFrom: uuid('spawned_from'),
    /**
     * Project Island W03: optional accent color (palette `LABEL_COLORS`) and title image (reference to project file
     * + small derived preview image; removal never deletes the source file)
     */
    accent: text('accent'),
    cover: jsonb('cover').$type<TaskCover>(),
    /** P18: Values of custom fields (Field ID → Value) */
    fields: jsonb('fields').$type<Record<string, string | number | boolean | string[]>>().notNull().default(sql`'{}'::jsonb`),
    /** Adjacent to the project overview (P9) */
    pinnedAt: ts('pinned_at'),
    /** Templates G05 (ADR 0062): Technical role (key in `project.settings.roles`) and date relative to deadlines */
    roleKey: text('role_key'),
    anchorRule: jsonb('anchor_rule').$type<TaskAnchorRule>(),
    /** ADR 0114: Due relative to an event (walks along until someone changes or solves it by hand) */
    eventBinding: jsonb('event_binding').$type<TaskEventBinding>(),
    position: positionText('position').notNull(),
    /** 0.166 (W-R02): Order in the board by status, regardless of list */
    boardPosition: positionTextNull('board_position'),
    /**
     * 0.166.1 (W-R04, ADR 0173): last change relevant to approval – title, description, custom fields, checklist
     * text, attachments. Status, position, responsible persons, events do not change. „changed since approval
     */
    contentChangedAt: ts('content_changed_at'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    archivedAt: ts('archived_at'),
  },
  (t) => [
    uniqueIndex('task_project_id_idx').on(t.projectId, t.id),
    uniqueIndex('task_project_number_idx').on(t.projectId, t.number),
    // Real queries: List in order, open tasks per project, due dates
    index('task_list_pos_idx').on(t.listId, t.position, t.id),
    index('task_board_pos_idx').on(t.projectId, t.statusId, t.boardPosition),
    index('task_project_open_idx').on(t.projectId).where(sql`completed_at is null and archived_at is null`),
    // F4 (ADR 0284): list view pages (top-level tasks by position) without sorting the whole project
    index('task_project_page_open_idx').on(t.projectId, t.position, t.id).where(sql`archived_at is null and parent_id is null and completed_at is null`),
    index('task_project_page_done_idx').on(t.projectId, t.position, t.id).where(sql`archived_at is null and parent_id is null and completed_at is not null`),
    // F4: list counters in the snapshot as an index-only scan
    index('task_project_list_count_idx').on(t.projectId, t.listId, t.completedAt).where(sql`archived_at is null and parent_id is null`),
    index('task_due_idx').on(t.dueDate),
    index('task_palette_project_idx').on(t.projectId, sql`(completed_at is not null)`, t.updatedAt.desc(), t.id).where(sql`archived_at is null`),
    index('task_timed_due_idx').on(t.projectId, t.dueDate).where(sql`due_time is not null and archived_at is null`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.listId], foreignColumns: [taskList.projectId, taskList.id] }),
    foreignKey({ columns: [t.projectId, t.statusId], foreignColumns: [taskStatus.projectId, taskStatus.id] }),
    // Subtasks only in the same project
    foreignKey({ columns: [t.projectId, t.parentId], foreignColumns: [t.projectId, t.id] }),
    // Section only from your own list; dissolving sets it back
    foreignKey({ columns: [t.listId, t.sectionId], foreignColumns: [section.listId, section.id] }),
    index('task_parent_idx').on(t.parentId),
  ],
);


/** Several equals (Decision 26.10.2026); only project members */
export const taskAssignee = pgTable(
  'task_assignee',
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
    index('task_assignee_user_idx').on(t.userId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** P21: Guest release for individual tasks (including subtasks, comments, attachments, checklist) */
export const taskGrant = pgTable(
  'task_grant',
  {
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').notNull(),
    taskId: uuid('task_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId, t.taskId] }),
    index('task_grant_task_idx').on(t.taskId),
    foreignKey({ columns: [t.projectId, t.userId], foreignColumns: [projectMember.projectId, projectMember.userId] }).onDelete('cascade'),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** P25: Counter of task numbers per project (own line so that the project line is not blocked) */
export const taskCounter = pgTable('task_counter', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull().default(0),
});

/**
 * P26: Dependency “Task waits for...” – only within a project (island), without circles (examination in
 * service). `taskId` waits for `dependsOnId`.
 */
export const taskDependency = pgTable(
  'task_dependency',
  {
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    dependsOnId: uuid('depends_on_id').notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.dependsOnId] }),
    index('task_dependency_on_idx').on(t.dependsOnId),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.dependsOnId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0123: Task moved to another project – previous key remains resolvable ()`GET /keys/:key`, traceable
 * origin. Only identifiers, no content.
 */
export const taskMoved = pgTable(
  'task_moved',
  {
    fromProjectId: uuid('from_project_id').notNull(),
    fromNumber: integer('from_number').notNull(),
    taskId: uuid('task_id').notNull(),
    movedBy: text('moved_by').references(() => user.id, { onDelete: 'set null' }),
    movedAt: ts('moved_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.fromProjectId, t.fromNumber] }), index('task_moved_task_idx').on(t.taskId)],
);

/**
 * ADR 0170 (briefing “Contexts” W3): optional requirement for entry into a status. Only conditions via IDs (no
 * scripts, no second release status). `kind`: `assignee` (responsible project member), `predecessors`
 * (completed all real predecessors), `approval` (obligatory approval of the task), `field` (mandatory
 * indication – `ref` is `dueDate`, `description`, `priority` or the ID of a separate field). `mode` notice or
 * block; `exception` allows the line to pass a block with justification (standard off).
 */
export const statusRule = pgTable(
  'status_rule',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    statusId: uuid('status_id').notNull(),
    kind: text('kind').$type<'assignee' | 'predecessors' | 'approval' | 'field'>().notNull(),
    ref: text('ref'),
    mode: text('mode').$type<'hint' | 'block'>().notNull().default('block'),
    exception: boolean('exception').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('status_rule_status_idx').on(t.projectId, t.statusId),
    foreignKey({ columns: [t.projectId, t.statusId], foreignColumns: [taskStatus.projectId, taskStatus.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** One canonical task per imported source record. Explicit copies have no binding. */
export const taskImportRecord = pgTable('task_import_record', {
  taskId: uuid('task_id').primaryKey().references(() => task.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  externalId: text('external_id').notNull(),
}, t => [index('task_import_record_lookup').on(t.source, t.externalId)]);
