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
 * Projektablage (Paket P11). Ordner bilden einen Baum (parent_id), Dateien haben Fassungen (file_version); die
 * aktuelle Fassung zeigt `current_version_id`. Gelöscht = im Papierkorb (deleted_at), nach WERFT_TRASH_DAYS endgültig
 * entfernt. Ordner werden nicht gelöscht, sondern aufgelöst (Inhalt wandert eine Ebene nach oben).
 */
export const folder = pgTable(
  'folder',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    /** Bereich (P14), null = Allgemein */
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

/** Verknüpfung Datei ↔ Aufgabe (beliebig viele in beide Richtungen, nur innerhalb eines Projekts) */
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
 * Projektinsel W08: Rückmeldungen direkt an der Datei. Jede bezieht sich auf die betrachtete, unveränderliche Fassung
 * (`versionId` + Nummer als Schnappschuss) – eine neue Fassung überschreibt den Bezug nie. Antworten hängen an ihrer
 * Wurzel (`parentId`); offen/geklärt gilt für die Wurzel. `anchor` ist für spätere Markierungen auf PDF-Seiten/Bildern
 * vorbereitet (Seite, normierte Koordinaten). `taskId`: aus dieser Rückmeldung abgeleitete Aufgabe (Rückverweis).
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
    /** Gesamtabnahme 0.58: true = einer bestehenden Aufgabe zugeordnet (F02), false = Aufgabe daraus entstanden */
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

/** W08: persönlicher Lesestand je Datei – „neu“ heißt: seit meinem letzten Öffnen neue Fassung oder fremde Rückmeldung */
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
 * ADR 0130 (Nachprüfung 0.111 U06): Vorschau einer Office-Fassung als PDF – je Fassung genau eine, das Original bleibt
 * unverändert. Zustand `pending` → `ready` | `failed` (mit festem Grund) | `unsupported`.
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
 * 0.152 (ADR 0154): Tags an Dateien – projektweite Begriffe („Presse“, „Vertrag“), mehrere je Datei, an der Datei
 * (nicht an einer Fassung). Tags ändern weder Ordner noch Sichtbarkeit und sind keine Berechtigungsgruppen.
 * `curated` = von der Projektleitung gepflegter, öffentlicher Projektbegriff (immer sichtbar); andere Begriffe erscheint
 * nur, wer sie angelegt hat oder wer eine damit markierte Datei sehen darf.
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
 * 0.152 (ADR 0154): gespeicherte Datei-Ansicht – Filter, Sortierung, Geltungsbereich und Darstellungsart. Persönlich
 * ist Standard; geteilte Ansichten legt nur die Projektleitung an. Beim Öffnen filtert der Server immer für die
 * aktuelle Person – eine Ansicht verleiht keine Rechte.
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
