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
 * Aufgabenmodell (ADR 0006): Jede Aufgabe gehört zu genau einem Projekt und einer Liste. `area_id` ist für
 * Bereiche vorbereitet (Stufe 2) und bleibt bis dahin leer. Zusammengesetzte Fremdschlüssel erzwingen, dass Liste,
 * Status und Elternaufgabe im selben Projekt liegen.
 */
export const taskList = pgTable(
  'task_list',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Bereich (P14), null = Allgemein */
    areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
    /** null = automatisch angelegte erste Liste (Regel R6) */
    name: text('name'),
    color: text('color'),
    icon: text('icon').$type<import('@werft/domain').SymbolId>(),
    /** null = Projektvorgabe; eigene Spalten gehören zu dieser Liste. */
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
    /** Hinweis-Grenze offener Karten (P9) */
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
 * Abschnitte innerhalb einer Liste (Paket P8): Überschriften, unter denen Aufgaben gruppiert stehen. Erscheinen erst,
 * wenn jemand einen anlegt (Regel R2). Auflösen = Aufgaben bleiben, stehen dann ohne Abschnitt.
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

/** W03: Titelbild einer Aufgabe – `key` ist das abgeleitete Vorschaubild im Dateispeicher */
export interface TaskCover {
  fileId: string;
  key: string;
  /** senkrechter Bildausschnitt in Prozent (0 = oben, 100 = unten) */
  y: number;
  alt: string;
  /** Seitenverhältnis des Vorschaubilds (Breite/Höhe) */
  ratio: number;
  /** Typ des Vorschaubilds */
  mime?: string;
  at: string;
}

/** ADR 0114: Bindung der Fälligkeit an den Beginn eines Termins (`offset` < 0 = davor) */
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
    /** P25: laufende Nummer im Projekt – vergibt der Trigger `task_number` (Migration 0021), nie selbst setzen */
    number: integer('number').notNull().default(0),
    listId: uuid('list_id').notNull(),
    areaId: uuid('area_id'),
    /** Abschnitt in der Liste (P8); null = ohne Abschnitt */
    sectionId: uuid('section_id'),
    parentId: uuid('parent_id'),
    title: text('title').notNull(),
    description: text('description'),
    descriptionDoc: jsonb('description_doc').$type<DescriptionNode>(),
    statusId: uuid('status_id').notNull(),
    completedAt: ts('completed_at'),
    startDate: date('start_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    /** ADR 0370: optionale Uhrzeit HH:MM zur Fälligkeit (Zeitzone des Projekts) */
    dueTime: text('due_time'),
    priority: smallint('priority'),
    /** P19: Meilenstein; Wiederholung (wandert beim Erledigen auf die nächste Aufgabe) */
    milestone: boolean('milestone').notNull().default(false),
    repeat: jsonb('repeat').$type<Repeat>(),
    /** die nächste Wiederholung gibt es schon (diese Aufgabe ist Verlauf der Serie) */
    repeatSpawned: boolean('repeat_spawned').notNull().default(false),
    /** Briefing „Arbeitsfreude“ AF12: aus welcher erledigten Aufgabe diese Wiederholung entstand (für Rückgängig) */
    spawnedFrom: uuid('spawned_from'),
    /** Projektinsel W03: optionale Akzentfarbe (Palette `LABEL_COLORS`) und Titelbild (Verweis auf Projektdatei + kleines
     *  abgeleitetes Vorschaubild; Entfernen löscht nie die Quelldatei) */
    accent: text('accent'),
    cover: jsonb('cover').$type<TaskCover>(),
    /** P18: Werte eigener Felder (Feld-ID → Wert) */
    fields: jsonb('fields').$type<Record<string, string | number | boolean | string[]>>().notNull().default(sql`'{}'::jsonb`),
    /** Auf der Projektübersicht angeheftet (P9) */
    pinnedAt: ts('pinned_at'),
    /** Vorlagen G05 (ADR 0062): Fachrolle (Schlüssel in `project.settings.roles`) und Termin relativ zu Stichtagen */
    roleKey: text('role_key'),
    anchorRule: jsonb('anchor_rule').$type<TaskAnchorRule>(),
    /** ADR 0114: Fälligkeit relativ zu einem Termin (wandert mit, bis jemand sie von Hand ändert oder löst) */
    eventBinding: jsonb('event_binding').$type<TaskEventBinding>(),
    position: positionText('position').notNull(),
    /** 0.166 (W-R02): Reihenfolge im Board je Status, unabhängig von der Liste */
    boardPosition: positionTextNull('board_position'),
    /**
     * 0.166.1 (W-R04, ADR 0173): letzte abnahmerelevante Änderung – Titel, Beschreibung, eigene Felder, Checklistentext,
     * Anhänge. Status, Position, Zuständige, Termine ändern sie nicht. „Seit der Abnahme geändert“ misst daran.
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
    // Echte Abfragen: Liste in Reihenfolge, offene Aufgaben je Projekt, Fälligkeiten
    index('task_list_pos_idx').on(t.listId, t.position, t.id),
    index('task_board_pos_idx').on(t.projectId, t.statusId, t.boardPosition),
    index('task_project_open_idx').on(t.projectId).where(sql`completed_at is null and archived_at is null`),
    // F4 (ADR 0284): list view pages (top-level tasks by position) without sorting the whole project
    index('task_project_page_open_idx').on(t.projectId, t.position, t.id).where(sql`archived_at is null and parent_id is null and completed_at is null`),
    index('task_project_page_done_idx').on(t.projectId, t.position, t.id).where(sql`archived_at is null and parent_id is null and completed_at is not null`),
    // F4: list counters in the snapshot as an index-only scan
    index('task_project_list_count_idx').on(t.projectId, t.listId, t.completedAt).where(sql`archived_at is null and parent_id is null`),
    index('task_due_idx').on(t.dueDate),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.listId], foreignColumns: [taskList.projectId, taskList.id] }),
    foreignKey({ columns: [t.projectId, t.statusId], foreignColumns: [taskStatus.projectId, taskStatus.id] }),
    // Unteraufgaben nur im selben Projekt
    foreignKey({ columns: [t.projectId, t.parentId], foreignColumns: [t.projectId, t.id] }),
    // Abschnitt nur aus der eigenen Liste; Auflösen setzt ihn zurück
    foreignKey({ columns: [t.listId, t.sectionId], foreignColumns: [section.listId, section.id] }),
    index('task_parent_idx').on(t.parentId),
  ],
);


/** Mehrere gleichrangige Zuständige (Entscheidung 26.10.2026); nur Projektmitglieder */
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

/** P21: Gast-Freigabe für einzelne Aufgaben (samt Unteraufgaben, Kommentaren, Anhängen, Checkliste) */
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

/** P25: Zähler der Aufgaben-Nummern je Projekt (eigene Zeile, damit die Projektzeile nicht gesperrt wird) */
export const taskCounter = pgTable('task_counter', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull().default(0),
});

/**
 * P26: Abhängigkeit „Aufgabe wartet auf …“ – nur innerhalb eines Projekts (Insel), ohne Kreise (Prüfung im Service).
 * `taskId` wartet auf `dependsOnId`.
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
 * ADR 0123: Aufgabe in ein anderes Projekt verschoben – früherer Schlüssel bleibt auflösbar (`GET /keys/:key`), Herkunft
 * nachvollziehbar. Nur Kennungen, keine Inhalte.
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
 * ADR 0170 (Briefing „Zusammenhänge“ W3): optionale Voraussetzung für den Eintritt in einen Status. Nur Bedingungen über
 * IDs (keine Skripte, kein zweiter Freigabestatus). `kind`: `assignee` (zuständiges Projektmitglied), `predecessors`
 * (alle echten Vorgänger erledigt), `approval` (erteilte Abnahme der Aufgabe), `field` (Pflichtangabe – `ref` ist
 * `dueDate`, `description`, `priority` oder die ID eines eigenen Felds). `mode` Hinweis oder Sperre; `exception` erlaubt
 * der Leitung, eine Sperre mit Begründung zu übergehen (Standard aus).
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
