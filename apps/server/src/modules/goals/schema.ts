import { sql } from 'drizzle-orm';
import { boolean, check, date, doublePrecision, foreignKey, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/** Ziele & Risiken (ADR 0084): einfache Register mit Historie (Messwerte, Prüfungen) – Historie nur anfügen */
export const projectGoal = pgTable(
  'project_goal',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    criterion: text('criterion'),
    unit: text('unit'),
    baseline: doublePrecision('baseline'),
    target: doublePrecision('target'),
    dueDate: date('due_date', { mode: 'string' }),
    ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
    note: text('note'),
    state: text('state').notNull().default('open'),
    stateReason: text('state_reason'),
    /** ADR 0091: für Gäste im Statusbericht freigegeben */
    shared: boolean('shared').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_goal_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('project_goal_state', sql`${t.state} in ('open', 'achieved', 'missed', 'dropped')`),
  ],
);

export const goalMeasurement = pgTable(
  'goal_measurement',
  {
    id: uuid('id').primaryKey(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => projectGoal.id, { onDelete: 'cascade' }),
    value: doublePrecision('value').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    note: text('note'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('goal_measurement_goal_idx').on(t.goalId, t.date)],
);

export const projectRisk = pgTable(
  'project_risk',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    title: text('title').notNull(),
    cause: text('cause'),
    event: text('event'),
    impact: text('impact'),
    probability: integer('probability').notNull(),
    severity: integer('severity').notNull(),
    state: text('state').notNull().default('open'),
    ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
    nextReview: date('next_review', { mode: 'string' }),
    shared: boolean('shared').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('project_risk_project_idx').on(t.projectId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('project_risk_state', sql`${t.state} in ('open', 'watching', 'closed')`),
    check('project_risk_levels', sql`${t.probability} between 1 and 3 and ${t.severity} between 1 and 3`),
  ],
);

export const riskReview = pgTable(
  'risk_review',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    riskId: uuid('risk_id')
      .notNull()
      .references(() => projectRisk.id, { onDelete: 'cascade' }),
    probability: integer('probability').notNull(),
    severity: integer('severity').notNull(),
    state: text('state').notNull(),
    nextReview: date('next_review', { mode: 'string' }),
    note: text('note'),
    reviewedBy: text('reviewed_by').references(() => user.id, { onDelete: 'set null' }),
    reviewedAt: ts('reviewed_at').notNull().defaultNow(),
  },
  (t) => [index('risk_review_risk_idx').on(t.riskId, t.reviewedAt)],
);
