import { bigint, boolean, bigserial, index, integer, jsonb, pgTable, primaryKey, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { ts } from './types.js';

/**
 * Ereignisprotokoll (Leitlinie, Seite 8). `seq` vergibt ein Commit-Trigger je Strom (scope_type, scope_id) in
 * Commit-Reihenfolge und schickt NOTIFY – siehe Migration 0000. `workspace_id` dient der Mandantenprüfung.
 */
export const event = pgTable(
  'event',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    scopeType: text('scope_type').notNull(),
    scopeId: uuid('scope_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    seq: bigint('seq', { mode: 'number' }),
    type: text('type').notNull(),
    entityId: text('entity_id'),
    opId: text('op_id'),
    actorId: text('actor_id'),
    payload: jsonb('payload'),
    /** Für den Verlauf: was sich geändert hat (Paket P6). Nur Daten, die alle im Strom sehen dürfen. */
    meta: jsonb('meta'),
    /**
     * Zugriffsbereich (P15): `scoped` = Inhalt eines Bereichs (`area_id`, null = Allgemein). Zugestellt und im
     * Verlauf gezeigt wird nur, wer diesen Bereich sieht. Nicht `scoped` = Projektstruktur, für alle im Strom.
     */
    areaId: uuid('area_id'),
    /** P21: Aufgabe, um die es geht (Gäste mit Aufgaben-Freigabe sehen nur deren Ereignisse) */
    taskId: uuid('task_id'),
    scoped: boolean('scoped').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('event_scope_seq_idx').on(t.scopeType, t.scopeId, t.seq),
    index('event_created_idx').on(t.createdAt),
  ],
);

/**
 * Idempotenz (Leitlinie, Seite 6): Eine opId wird je Bereich (Workspace-ID oder „instance“) und Person genau
 * einmal reserviert – in derselben Transaktion wie die Änderung. Der Primärschlüssel erzwingt die Eindeutigkeit
 * auch bei parallelen Wiederholungen; `request_hash` erkennt eine wiederverwendete opId mit anderem Inhalt.
 */
export const operation = pgTable(
  'operation',
  {
    scope: text('scope').notNull(),
    actorId: text('actor_id').notNull(),
    opId: text('op_id').notNull(),
    kind: text('kind').notNull(),
    requestHash: text('request_hash').notNull(),
    status: smallint('status').notNull(),
    response: jsonb('response'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.actorId, t.opId] }), index('operation_created_idx').on(t.createdAt)],
);

/**
 * Dauerhafte Hintergrundaufträge (Leitlinie, Seite 10): E-Mails und andere externe Effekte werden in der
 * fachlichen Transaktion eingereiht und danach von einem Arbeiter mit begrenzten Wiederholungen ausgeführt.
 */
export const job = pgTable(
  'job',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(6),
    runAt: ts('run_at').notNull().defaultNow(),
    lockedAt: ts('locked_at'),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('job_due_idx').on(t.runAt).where(sql`status = 'pending'`)],
);

/**
 * ADR 0275: larger messages between server processes (NOTIFY carries at most 8000 bytes, so only the row id is sent).
 * Fleeting: rows older than 15 minutes are removed by housekeeping.
 */
export const clusterRelay = pgTable(
  'cluster_relay',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    channel: text('channel').notNull(),
    payload: text('payload').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('cluster_relay_created_idx').on(t.createdAt)],
);

/**
 * ADR 0285: rate limits shared by all server processes (counter per key and window). Fleeting – the migration makes
 * the table UNLOGGED; expired rows are removed along the way.
 */
export const rateLimit = pgTable(
  'rate_limit',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    resetAt: ts('reset_at').notNull(),
  },
  (t) => [index('rate_limit_reset_idx').on(t.resetAt)],
);

/**
 * ADR 0279: one-time sign-in codes – a sign-in way outside Better Auth (SAML) proves the person, then the browser
 * exchanges the code at `/api/auth/sign-in-code` for a normal session. Only the checksum is stored; 2 minutes, once.
 */
export const signInCode = pgTable('sign_in_code', {
  hash: text('hash').primaryKey(),
  userId: text('user_id').notNull(),
  redirect: text('redirect').notNull(),
  expiresAt: ts('expires_at').notNull(),
});

/**
 * ADR 0300: delivery log – every mail Werft sends and every message to webhooks and chat channels: when, to whom, which
 * kind, from which project, triggered by whom, with what result. No content; the subject only if the administration
 * switched it on. Kept for its own (short) retention. `recipient` is the mail address or the host of the webhook URL.
 */
export const deliveryLog = pgTable(
  'delivery_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: ts('at').notNull().defaultNow(),
    channel: text('channel').notNull(),
    kind: text('kind').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject'),
    workspaceId: uuid('workspace_id'),
    projectId: uuid('project_id'),
    actorId: text('actor_id'),
    trigger: text('trigger').notNull().default('system'),
    status: text('status').notNull(),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    doneAt: ts('done_at'),
  },
  (t) => [index('delivery_log_at_idx').on(t.at), index('delivery_log_workspace_idx').on(t.workspaceId, t.at), index('delivery_log_recipient_idx').on(t.recipient, t.at)],
);

/**
 * ADR 0281: audit log – append-only record of security-relevant actions (sign-ins, access and rights, settings,
 * exports, deletions). Content changes stay in the event history of the projects. No secrets, no content; kept for the
 * retention set in the administration. `actor_email` is a snapshot (the account may be gone later).
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: ts('at').notNull().defaultNow(),
    action: text('action').notNull(),
    actorId: text('actor_id'),
    actorEmail: text('actor_email'),
    workspaceId: uuid('workspace_id'),
    projectId: uuid('project_id'),
    target: text('target'),
    via: text('via').notNull(),
    ip: text('ip'),
    detail: jsonb('detail'),
  },
  (t) => [index('audit_log_at_idx').on(t.at), index('audit_log_workspace_idx').on(t.workspaceId, t.at), index('audit_log_actor_idx').on(t.actorId, t.at)],
);
