import { bigint, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { DescriptionNode } from '@werft/domain';
import { user } from '../../platform/db/authSchema.js';
import { bytea, positionText, ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';
import { area } from '../areas/schema.js';

/**
 * Notizen und Dokumente (Paket P12). Seiten bilden je Projekt einen Baum. Der Inhalt ist ein Yjs-Dokument
 * (gemeinsames Live-Schreiben); daneben liegen daraus erzeugtes HTML und reiner Text (Suche, Export, Versionen).
 * `doc_id` wechselt, wenn der Inhalt als Ganzes ersetzt wird (Version wiederhergestellt) – dann beginnen alle
 * Browser mit dem neuen Dokument.
 */
export const docPage = pgTable(
  'doc_page',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    parentId: uuid('parent_id'),
    title: text('title').notNull(),
    noteDate: date('note_date', { mode: 'string' }),
    tags: text('tags').array().notNull().default([]),
    /** Bereich (P14), null = Allgemein */
    areaId: uuid('area_id').references(() => area.id, { onDelete: 'set null' }),
    position: positionText('position').notNull(),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    /** P22: zuletzt über einen Freigabelink bearbeitet (angegebener Name) */
    updatedByLink: text('updated_by_link'),
    archivedAt: ts('archived_at'),
    /** ADR 0136: optionale Wissenspflege (verantwortlich, zuletzt geprüft, nächste Prüfung) */
    reviewOwnerId: text('review_owner_id').references(() => user.id, { onDelete: 'set null' }),
    reviewedOn: date('reviewed_on', { mode: 'string' }),
    reviewDue: date('review_due', { mode: 'string' }),
    /** ADR 0137: Herkunft aus einem Wiki-Paket (`paket:seite`) – erneuter Import erzeugt keine unbemerkten Duplikate */
    importKey: text('import_key'),
    /** 0.291 (ADR 0297): optional symbol and colour in the page tree, like areas */
    icon: text('icon').$type<import('@werft/domain').SymbolId>(),
    color: text('color'),
  },
  (t) => [
    uniqueIndex('doc_page_project_id_idx').on(t.projectId, t.id),
    index('doc_page_parent_idx').on(t.projectId, t.parentId, t.position),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    foreignKey({ columns: [t.projectId, t.parentId], foreignColumns: [t.projectId, t.id] }).onDelete('cascade'),
  ],
);

export const docContent = pgTable(
  'doc_content',
  {
    pageId: uuid('page_id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    docId: uuid('doc_id').notNull(),
    state: bytea('state').notNull(),
    html: text('html').notNull().default(''),
    text: text('text').notNull().default(''),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade')],
);

/** Versionen: automatisch (spätestens alle 10 Minuten aktiver Bearbeitung), von Hand gesichert, vor Wiederherstellen */
export const docVersion = pgTable(
  'doc_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    pageId: uuid('page_id').notNull(),
    number: integer('number').notNull(),
    kind: text('kind').$type<'auto' | 'manual' | 'restore'>().notNull(),
    label: text('label'),
    state: bytea('state').notNull(),
    html: text('html').notNull(),
    text: text('text').notNull(),
    /** wer seit der vorigen Version mitgeschrieben hat (bzw. gesichert hat) */
    authors: text('authors').array().notNull().default([]),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('doc_version_number_idx').on(t.pageId, t.number),
    foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Wer an einer Seite mitgeschrieben hat (Konzept: „Autor*in und Mitbearbeitende“) */
export const docContributor = pgTable(
  'doc_contributor',
  {
    projectId: uuid('project_id').notNull(),
    pageId: uuid('page_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    lastAt: ts('last_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.userId] }),
    foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * Kommentare an Textstellen. Die Stelle trägt im Dokument eine Markierung mit der Thread-ID (`thread_id` = ID des
 * ersten Kommentars); Antworten hängen am selben Thread. Kommentare bleiben personengebunden.
 */
export const docComment = pgTable(
  'doc_comment',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    pageId: uuid('page_id').notNull(),
    threadId: uuid('thread_id').notNull(),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    /** ADR 0230: formatierter Kommentar (wie an Aufgaben); `body` bleibt der Klartext für Suche, Mail und Hinweise */
    bodyDoc: jsonb('body_doc').$type<DescriptionNode>(),
    quote: text('quote'),
    resolvedAt: ts('resolved_at'),
    resolvedBy: text('resolved_by').references(() => user.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('doc_comment_page_idx').on(t.pageId, t.createdAt),
    index('doc_comment_thread_idx').on(t.threadId),
    foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Bilder in Dokumenten (nur Rasterbilder, eingebettet ausgeliefert) */
export const docAsset = pgTable(
  'doc_asset',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    pageId: uuid('page_id').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    storageKey: text('storage_key').notNull(),
    uploaderId: text('uploader_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('doc_asset_page_idx').on(t.pageId), foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade')],
);

/** P22: wer ohne Konto über einen Freigabelink mitgeschrieben hat (angegebener Name, je Seite) */
export const docLinkContributor = pgTable(
  'doc_link_contributor',
  {
    projectId: uuid('project_id').notNull(),
    pageId: uuid('page_id').notNull(),
    name: text('name').notNull(),
    lastAt: ts('last_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.name] }),
    foreignKey({ columns: [t.projectId, t.pageId], foreignColumns: [docPage.projectId, docPage.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * ADR 0136: Seitenverweise (Knoten `werftPageLink` mit stabiler Seiten-ID) – beim Speichern aus dem Inhalt abgeleitet,
 * für automatische Rückverweise. Gelesen wird nur, was die betrachtende Person sieht.
 */
export const pageRef = pgTable(
  'page_ref',
  {
    projectId: uuid('project_id').notNull(),
    fromPageId: uuid('from_page_id').notNull(),
    toPageId: uuid('to_page_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.fromPageId, t.toPageId] }), index('page_ref_to_idx').on(t.toPageId), foreignKey({ columns: [t.fromPageId], foreignColumns: [docPage.id] }).onDelete('cascade')],
);
