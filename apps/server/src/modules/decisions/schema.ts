import { date, foreignKey, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { DecisionOption, DecisionState } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Entscheidungsanfragen (G11 Stufe 1, ADR 0077). Eine verantwortliche Person dokumentiert die Wahl; Beratung läuft
 * über Verknüpfungen (Material, Gespräch). Entwurf → Offen → Entschieden oder Zurückgezogen. Sichtbarkeit nach
 * Bereich; Entwürfe sieht nur, wer sie angelegt hat.
 */
export const decisionRequest = pgTable(
  'decision_request',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    question: text('question').notNull(),
    context: text('context'),
    options: jsonb('options').$type<DecisionOption[]>().notNull().default([]),
    responsibleId: text('responsible_id').references(() => user.id, { onDelete: 'set null' }),
    dueDate: date('due_date', { mode: 'string' }),
    state: text('state').$type<DecisionState>().notNull().default('open'),
    /** Ursprung: Gesprächsthema (kein Fremdschlüssel – das Thema kann gelöscht werden, die Anfrage bleibt) */
    topicId: uuid('topic_id'),
    withdrawnAt: ts('withdrawn_at'),
    withdrawReason: text('withdraw_reason'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('decision_request_project_idx').on(t.projectId, t.state),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Festgehaltene Entscheidung – nur anfügen, nie ändern; eine neue ersetzt die vorige (`supersedes_id`) */
export const decisionRecord = pgTable(
  'decision_record',
  {
    id: uuid('id').primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => decisionRequest.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    optionId: text('option_id'),
    text: text('text').notNull(),
    rationale: text('rationale'),
    decidedBy: text('decided_by').references(() => user.id, { onDelete: 'set null' }),
    decidedAt: ts('decided_at').notNull().defaultNow(),
    supersedesId: uuid('supersedes_id'),
  },
  (t) => [index('decision_record_request_idx').on(t.requestId, t.decidedAt)],
);
