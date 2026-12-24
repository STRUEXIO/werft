import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Project input ADR 0064: one Engine for manual collection, form and mail`intake_item` holds subject,
 * condition, jurisdiction and sender as a snapshot; messages (`intake_message`) are original, internal notes
 * and outgoing replies`intake_receipt` ensure Idempotence per source. Assignments to tasks/topics run over
 * `content_link` (species) `intake`.
 */
export const intakeItem = pgTable(
  'intake_item',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Area (zero = “general”) – visibility as material */
    areaId: uuid('area_id'),
    source: text('source').$type<'manual' | 'form' | 'mail'>().notNull(),
    subject: text('subject').notNull(),
    state: text('state').$type<'new' | 'clarify' | 'assigned' | 'closed' | 'spam'>().notNull().default('new'),
    assigneeId: text('assignee_id').references(() => user.id, { onDelete: 'set null' }),
    needsReply: boolean('needs_reply').notNull().default(false),
    senderName: text('sender_name'),
    senderEmail: text('sender_email'),
    formId: uuid('form_id'),
    result: text('result'),
    /** Receipt: random, non-guessable, short */
    receipt: text('receipt').notNull(),
    /** 0.311: waiting list (quota was full on submission) – does not count as a place */
    waitlisted: boolean('waitlisted').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    receivedAt: ts('received_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** ADR 0090: Shortened by deadline – Subject, result and links remain */
    redactedAt: ts('redacted_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('intake_item_project_idx').on(t.projectId, t.state, t.receivedAt),
    uniqueIndex('intake_item_receipt_idx').on(t.receipt),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export const intakeMessage = pgTable(
  'intake_message',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => intakeItem.id, { onDelete: 'cascade' }),
    direction: text('direction').$type<'in' | 'internal' | 'out'>().notNull(),
    /** clean text (not HTML) */
    body: text('body').notNull(),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    fromName: text('from_name'),
    fromEmail: text('from_email'),
    toEmail: text('to_email'),
    /** Message ID (Mail) – for answers and thread assignment */
    mailId: text('mail_id'),
    delivery: text('delivery').$type<'queued' | 'sent' | 'failed'>(),
    auto: boolean('auto').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('intake_message_item_idx').on(t.itemId, t.createdAt),
    index('intake_message_mail_idx').on(t.projectId, t.mailId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Delivery receipt: unique per project, source and stable delivery ID (form submission, message ID) */
export const intakeReceipt = pgTable(
  'intake_receipt',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    source: text('source').$type<'form' | 'mail'>().notNull(),
    externalId: text('external_id').notNull(),
    itemId: uuid('item_id').references(() => intakeItem.id, { onDelete: 'set null' }),
    messageId: uuid('message_id'),
    /** Form version and original replies or mail header data */
    payload: jsonb('payload'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('intake_receipt_unique').on(t.projectId, t.source, t.externalId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

export interface FormFieldRow {
  key: string;
  label: string;
  kind: 'text' | 'long' | 'email' | 'phone' | 'date' | 'choice' | 'multi' | 'number' | 'check' | 'file' | 'section' | 'consent';
  required: boolean;
  help?: string;
  options?: string[];
  role?: 'subject' | 'name' | 'email';
  page?: boolean;
  prefill?: boolean;
}

/** Form (G03): Draft → open → paused; public only via `token`, never via project IDs */
export const intakeForm = pgTable(
  'intake_form',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    intro: text('intro').notNull().default(''),
    fields: jsonb('fields').$type<FormFieldRow[]>().notNull(),
    confirm: text('confirm').notNull().default(''),
    state: text('state').$type<'draft' | 'open' | 'paused'>().notNull().default('draft'),
    /** 0.311: waiting list once the quota is reached */
    waitlist: boolean('waitlist').notNull().default(false),
    /** 0.317 (ADR 0317): proof-of-work check in the browser (ALTCHA protocol) in addition to the honeypot */
    challenge: boolean('challenge').notNull().default(false),
    token: text('token').notNull(),
    /** 0.99 (ADR 0099): Accept submission only after confirmation of the email address */
    verifyEmail: boolean('verify_email').notNull().default(false),
    /** 0.296 (ADR 0303): quota – the form takes at most this many submissions (null = unlimited) */
    submissionLimit: integer('submission_limit'),
    limitText: text('limit_text').notNull().default(''),
    /** 0.297 (ADR 0304): https origins allowed to show the form in an iframe */
    embedOrigins: jsonb('embed_origins').$type<string[]>().notNull().default([]),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('intake_form_token_idx').on(t.token),
    index('intake_form_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/**
 * mail receipt of a project (G04), ADR 0065: Plus address `<lokal>+<token>@<domain>` Open accepts, pauses,
 * leaves incoming mail (not lost) until it is opened again.
 */
export const intakeChannel = pgTable(
  'intake_channel',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    kind: text('kind').$type<'mail'>().notNull().default('mail'),
    areaId: uuid('area_id'),
    token: text('token').notNull(),
    state: text('state').$type<'open' | 'paused'>().notNull().default('open'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('intake_channel_token_idx').on(t.token),
    uniqueIndex('intake_channel_project_idx').on(t.projectId, t.kind),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** attachment of an incoming mail – in the field of view of the process, never public; download only with `nosniff` */
export const intakeAttachment = pgTable(
  'intake_attachment',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => intakeItem.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => intakeMessage.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('intake_attachment_message_idx').on(t.messageId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);

/**
 * Unassignable mails (unknown or paused address, error): header data for tracking – the mail remains in the
 * mailbox (marked), nothing is quietly lost.
 */
export const intakeQuarantine = pgTable(
  'intake_quarantine',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mailId: text('mail_id').notNull(),
    fromAddress: text('from_address'),
    toAddresses: text('to_addresses'),
    subject: text('subject'),
    reason: text('reason').$type<'unrouted' | 'paused' | 'archived' | 'reply' | 'error'>().notNull(),
    detail: text('detail'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('intake_quarantine_mail_idx').on(t.mailId, t.reason)],
);

/**
 * W2 (ADR 0073): file from a public form uploaded BEFORE submission, belongs to exactly one submission ID; only
 * the submission makes it attachments of the process (`used_at`).
 */
export const intakeUpload = pgTable(
  'intake_upload',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    formId: uuid('form_id')
      .notNull()
      .references(() => intakeForm.id, { onDelete: 'cascade' }),
    submissionId: uuid('submission_id').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    usedAt: ts('used_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('intake_upload_submission_idx').on(t.formId, t.submissionId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);

/**
 * 0.99 (ADR 0099): Submission waiting for confirmation of the email address outside the input (no reading
 * paths, no hints, no rules) until the link is clicked; after 23 h it expires (before the uploads are cleaned
 * up).
 */
export const formPending = pgTable(
  'form_pending',
  {
    submissionId: uuid('submission_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    formId: uuid('form_id')
      .notNull()
      .references(() => intakeForm.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    email: text('email').notNull(),
    answers: jsonb('answers').$type<Record<string, unknown>>().notNull(),
    /** after confirmation: the resulting process (second click → same receipt) */
    itemId: uuid('item_id').references(() => intakeItem.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [uniqueIndex('form_pending_token_idx').on(t.tokenHash), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);

/** ADR 0317: solved form challenges, each usable once (until it expires) */
export const formChallengeUsed = pgTable('form_challenge_used', {
  challenge: text('challenge').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
});
