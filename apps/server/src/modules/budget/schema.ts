import { bigint, boolean, date, foreignKey, index, integer, pgTable, primaryKey, text, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/**
 * Budget & Kosten (ADR 0082): Position (Plan) → Kostenzusage → Ist-Kosten. Beträge in Cent, eine Projektwährung.
 * Belege und Angebote sind vorhandene Dateien der Ablage (kein zweiter Belegspeicher).
 */
const cents = (name: string) => bigint(name, { mode: 'number' });

export const budgetLine = pgTable(
  'budget_line',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    category: text('category'),
    planCents: cents('plan_cents').notNull().default(0),
    currency: text('currency').notNull().default('EUR'),
    responsibleId: text('responsible_id').references(() => user.id, { onDelete: 'set null' }),
    periodStart: date('period_start', { mode: 'string' }),
    periodEnd: date('period_end', { mode: 'string' }),
    note: text('note'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('budget_line_project_idx').on(t.projectId), foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade')],
);

export const budgetCommitment = pgTable(
  'budget_commitment',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    lineId: uuid('line_id')
      .notNull()
      .references(() => budgetLine.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    vendor: text('vendor'),
    amountCents: cents('amount_cents').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    fileId: uuid('file_id'),
    /** ADR 0116: für diese Aufgabe beauftragt (Bezug, kein zweiter Betrag) */
    taskId: uuid('task_id'),
    cancelled: boolean('cancelled').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('budget_commitment_line_idx').on(t.lineId)],
);

export const budgetExpense = pgTable(
  'budget_expense',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id').notNull(),
    lineId: uuid('line_id')
      .notNull()
      .references(() => budgetLine.id, { onDelete: 'cascade' }),
    commitmentId: uuid('commitment_id').references(() => budgetCommitment.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    amountCents: cents('amount_cents').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    receiptFileId: uuid('receipt_file_id'),
    /** ADR 0116: für diese Aufgabe ausgegeben */
    taskId: uuid('task_id'),
    /** 0.141 (N05): aus Zeitkosten erzeugt – Betrag nur über die Zeit korrigierbar */
    origin: text('origin').$type<'time'>(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('budget_expense_line_idx').on(t.lineId), index('budget_expense_receipt_idx').on(t.projectId, t.receiptFileId)],
);

/**
 * ADR 0139: anteilige Zuordnung einer Budgetposition zu einer Aufgabe (z. B. 1.200 € von 5.000 € „Technik“). Nur
 * Aufteilung – keine Kosten, keine Zusage; Gesamtsumme und Anteil werden getrennt beschriftet. Je Paar ein Anteil.
 */
export const budgetAllocation = pgTable(
  'budget_allocation',
  {
    projectId: uuid('project_id').notNull(),
    lineId: uuid('line_id')
      .notNull()
      .references(() => budgetLine.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull(),
    cents: cents('cents').notNull(),
    note: text('note'),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('budget_allocation_task_idx').on(t.taskId), primaryKey({ columns: [t.lineId, t.taskId] as [AnyPgColumn, AnyPgColumn] })],
);
