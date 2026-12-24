import { bigint, boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { FileViewState, LinkCheckDto } from '@werft/contracts';

/** ADR 0363: where a linked external file lives */
export interface RemoteRef {
  serviceId: string;
  /** service mode: the service account used (null = each person with their own account) */
  accountId: string | null;
  root: string;
  item: string;
  /** stable id at the service (Graph item id, oc:fileid) */
  fileId: string | null;
  etag: string | null;
  mime: string;
  size: number | null;
  modifiedAt: string | null;
  name: string;
}
import { sql } from 'drizzle-orm';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { area } from '../areas/schema.js';
import { task } from '../tasks/schema.js';

/**
 * Project filing (package P11). Folders form a tree (parent_id), files have versions (file_version); the
 * current version shows `current_version_id`. Deleted = in the trash (deleted_at), finally removed after
 * WERFT_TRASH_DAYS. Folders are not deleted, but resolved (content moves up a level).
 */
export const folder = pgTable(
  'folder',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    /** Range (P14), zero = General */
    areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('folder_project_id_idx').on(t.projectId, t.id),
    index('folder_parent_idx').on(t.projectId, t.parentId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.parentId], foreignColumns: [t.projectId, t.id] }),
  ],
);

export const file = pgTable(
  'file',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    folderId: uuid('folder_id'),
    name: text('name').notNull(),
    currentVersionId: uuid('current_version_id'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    uniqueIndex('file_project_id_idx').on(t.projectId, t.id),
    index('file_folder_idx').on(t.projectId, t.folderId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.folderId], foreignColumns: [folder.projectId, folder.id] }),
  ],
);

export const fileVersion = pgTable(
  'file_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    fileId: uuid('file_id').notNull(),
    number: integer('number').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    uploaderId: text('uploader_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    /** 0.299 (ADR 0306): this version is a link (the blob holds the same address as an Internet shortcut) */
    linkUrl: text('link_url'),
    /** ADR 0318: last check of the address (only with the instance setting) */
    linkCheck: jsonb('link_check').$type<LinkCheckDto | null>(),
    /** ADR 0363: this version is a file in an external storage service (the blob is a shortcut to its web address) */
    remote: jsonb('remote').$type<RemoteRef | null>(),
  },
  (t) => [
    uniqueIndex('file_version_number_idx').on(t.fileId, t.number),
    foreignKey({ columns: [t.projectId, t.fileId], foreignColumns: [file.projectId, file.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Link file ↔ task (any number in both directions, only within a project) */
export const fileLink = pgTable(
  'file_link',
  {
    projectId: uuid('project_id').notNull(),
    fileId: uuid('file_id').notNull(),
    taskId: uuid('task_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fileId, t.taskId] }),
    index('file_link_task_idx').on(t.taskId),
    foreignKey({ columns: [t.projectId, t.fileId], foreignColumns: [file.projectId, file.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.taskId], foreignColumns: [task.projectId, task.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Project Island W08: Feedback directly on the file. Each refers to the considered, immutable version
 * (`versionId` + number as snapshot) – a new version never overwrites the reference. Answers are attached to
 * its root (`parentId`); open/cleared applies to the root. `anchor` is prepared for later markings on PDF
 * pages/images (page, standardized coordinates). `taskId`: task derived from this feedback (reference).
 */
export interface FileCommentAnchor {
  page?: number;
  /** ADR 0341: point in time (seconds) in a video or audio file */
  t?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export const fileComment = pgTable(
  'file_comment',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    fileId: uuid('file_id').notNull(),
    versionId: uuid('version_id').references(() => fileVersion.id, { onDelete: 'set null' }),
    versionNumber: integer('version_number').notNull(),
    parentId: uuid('parent_id'),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    anchor: jsonb('anchor').$type<FileCommentAnchor>(),
    state: text('state').$type<'open' | 'resolved'>().notNull().default('open'),
    resolvedBy: text('resolved_by').references(() => user.id, { onDelete: 'set null' }),
    resolvedAt: ts('resolved_at'),
    taskId: uuid('task_id'),
    /** Total approval 0.58: true = assigned to an existing task (F02), false = task resulted from this */
    taskAssigned: boolean('task_assigned').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('file_comment_file_idx').on(t.fileId, t.createdAt),
    index('file_comment_open_idx').on(t.projectId).where(sql`parent_id is null and state = 'open' and deleted_at is null`),
    foreignKey({ columns: [t.projectId, t.fileId], foreignColumns: [file.projectId, file.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** W08: personal reading status per file – “new” means: new version or third-party feedback since my last opening */
export const fileSeen = pgTable(
  'file_seen',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    projectId: uuid('project_id').notNull(),
    seenAt: ts('seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.fileId] }), foreignKey({ columns: [t.projectId, t.fileId], foreignColumns: [file.projectId, file.id] }).onDelete('cascade').onUpdate('cascade')],
);

/**
 * ADR 0130 (review 0.111 U06): Preview of an Office version as PDF – one version, the original remains
 * unchanged. State `pending` → `ready` | `failed` (with fixed reason) | `unsupported`.
 */
export const filePreview = pgTable('file_preview', {
  versionId: uuid('version_id')
    .primaryKey()
    .references(() => fileVersion.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull(),
  state: text('state').$type<'pending' | 'ready' | 'failed'>().notNull(),
  reason: text('reason').$type<'unavailable' | 'too_large' | 'encrypted' | 'damaged' | 'timeout' | 'too_many_pages' | null>(),
  storageKey: text('storage_key'),
  pages: integer('pages'),
  sheets: jsonb('sheets').$type<string[] | null>(),
  converter: text('converter'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/**
 * 0.152 (ADR 0154): Tags on files – project-wide terms (“press”, “contract”), several per file, on the file
 * (not on a version). Tags do not change folders, nor are they permission groups. `curated` = public project
 * term maintained by the project management (always visible); other terms appear only who created them or who
 * is allowed to see a file marked with them.
 */
export const fileTag = pgTable(
  'file_tag',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    color: text('color'),
    curated: boolean('curated').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('file_tag_project_id_idx').on(t.projectId, t.id),
    uniqueIndex('file_tag_name_idx').on(t.projectId, sql`lower(${t.name})`),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const fileTagLink = pgTable(
  'file_tag_link',
  {
    projectId: uuid('project_id').notNull(),
    fileId: uuid('file_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.fileId, t.tagId] }),
    index('file_tag_link_tag_idx').on(t.tagId),
    foreignKey({ columns: [t.projectId, t.fileId], foreignColumns: [file.projectId, file.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.projectId, t.tagId], foreignColumns: [fileTag.projectId, fileTag.id] }).onDelete('cascade'),
  ],
);

/**
 * 0.152 (ADR 0154): Stored file view – filter, sort, scope and display type. Personal is default; split views
 * create only the project lead. When opened, the server always filters for the current person – a view does not
 * grant rights.
 */
export const fileView = pgTable(
  'file_view',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    state: jsonb('state').$type<FileViewState>().notNull(),
    shared: boolean('shared').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('file_view_project_idx').on(t.projectId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);
