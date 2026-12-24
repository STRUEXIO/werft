import { date, foreignKey, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { InspectionParty, InspectionSection, InspectionTemplate } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * ADR 0339: on-site inspection protocols. Draft → signed (then unchangeable). The area follows the target folder at
 * creation. Signer names are typed by the parties (often people without an account) and live only in `signatures`.
 */
export const inspection = pgTable(
  'inspection',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    folderId: uuid('folder_id'),
    title: text('title').notNull(),
    template: text('template').$type<InspectionTemplate>().notNull().default('empty'),
    place: text('place').notNull().default(''),
    date: date('date', { mode: 'string' }),
    notes: text('notes').notNull().default(''),
    sections: jsonb('sections').$type<InspectionSection[]>().notNull().default([]),
    parties: jsonb('parties').$type<InspectionParty[]>().notNull().default([]),
    state: text('state').$type<'draft' | 'signed'>().notNull().default('draft'),
    /** sealed at signing: who signed as which party; the image is an `inspection_photo` of kind 'signature' */
    signatures: jsonb('signatures').$type<{ partyId: string; role: string; name: string; photoId: string; signedAt: string }[]>().notNull().default([]),
    fileId: uuid('file_id'),
    taskIds: jsonb('task_ids').$type<string[]>().notNull().default([]),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    signedBy: text('signed_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    signedAt: ts('signed_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('inspection_project_idx').on(t.projectId, t.state),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Photos of an inspection – stored through platform/files (JPEG, at most 1600 px), referenced by id from the items */
export const inspectionPhoto = pgTable(
  'inspection_photo',
  {
    id: uuid('id').primaryKey(),
    inspectionId: uuid('inspection_id')
      .notNull()
      .references(() => inspection.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    /** 'photo' (item photo) or 'signature' (sealed at signing) */
    kind: text('kind').$type<'photo' | 'signature'>().notNull().default('photo'),
    storageKey: text('storage_key').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('inspection_photo_inspection_idx').on(t.inspectionId)],
);
