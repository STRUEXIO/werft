import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Projekteingang (ADR 0064): EINE Engine für manuelle Erfassung, Formular und Mail. Ein Vorgang (`intake_item`) hält
 * Betreff, Zustand, Zuständigkeit und den Absender als Schnappschuss; Nachrichten (`intake_message`) sind Original,
 * interne Notizen und ausgehende Antworten. Zustellungen (`intake_receipt`) sichern Idempotenz je Quelle.
 * Zuordnungen zu Aufgaben/Themen laufen über `content_link` (Art `intake`).
 */
export const intakeItem = pgTable(
  'intake_item',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** Bereich (null = „Allgemein“) – Sichtbarkeit wie Material */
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
    /** Quittung: zufällig, nicht erratbar, kurz */
    receipt: text('receipt').notNull(),
    /** 0.311: waiting list (quota was full on submission) – does not count as a place */
    waitlisted: boolean('waitlisted').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    receivedAt: ts('received_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** ADR 0090: nach Frist gekürzt – Betreff, Ergebnis und Verknüpfungen bleiben */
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
    /** bereinigter Text (kein HTML) */
    body: text('body').notNull(),
    authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
    fromName: text('from_name'),
    fromEmail: text('from_email'),
    toEmail: text('to_email'),
    /** Message-ID (Mail) – für Antworten und Threadzuordnung */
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

/** Zustellquittung: eindeutig je Projekt, Quelle und stabiler Zustell-ID (Formular-Einreichung, Message-ID) */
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
    /** Formularfassung und ursprüngliche Antworten bzw. Mail-Kopfdaten */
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

/** Formular (G03): Entwurf → offen → pausiert; öffentlich nur über `token`, nie über Projekt-IDs */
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
    /** 0.99 (ADR 0099): Einreichung erst nach Bestätigung der E-Mail-Adresse annehmen */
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
 * Mail-Eingang eines Projekts (G04, ADR 0065): Plus-Adresse `<lokal>+<token>@<domain>` der Instanz-Adresse. Offen nimmt
 * an, pausiert lässt eingehende Mails liegen (nicht verloren), bis wieder geöffnet wird.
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

/** Anhang einer eingehenden Mail – im Sichtbereich des Vorgangs, nie öffentlich; Download nur mit `nosniff` */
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
 * Nicht zuordenbare Mails (unbekannte oder pausierte Adresse, Fehler): Kopfdaten zur Nachverfolgung – die Mail bleibt im
 * Postfach (markiert), nichts geht still verloren. Kein Inhalt, keine Anhänge.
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
 * W2 (ADR 0073): Datei aus einem öffentlichen Formular, hochgeladen VOR dem Absenden. Gehört zu genau einer
 * Einreichungs-ID; erst das Absenden macht daraus Anhänge des Vorgangs (`used_at`). Nicht verwendete werden nach 24 h
 * samt Datei gelöscht.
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
 * 0.99 (ADR 0099): Einreichung, die auf die Bestätigung der E-Mail-Adresse wartet. Liegt AUSSERHALB des Eingangs
 * (keine Lesewege, keine Hinweise, keine Regeln), bis der Link geklickt wird; nach 23 h verfällt sie (vor dem
 * Aufräumen der Uploads). Gespeichert ist nur der Hash des Bestätigungslinks.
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
    /** nach der Bestätigung: der entstandene Vorgang (zweiter Klick → dieselbe Quittung) */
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
