import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from '../../platform/db/authSchema.js';
import type { PlanPrefs, PlanOccurrence, PlanProvider, PlanDisplay, PlanHealth, PlanBlockState } from '@werft/domain';
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
export const planAccount = pgTable('personal_plan_account', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  prefs: jsonb('prefs').$type<PlanPrefs>().notNull(),
  revision: integer('revision').notNull().default(0),
});
export const planBlock = pgTable(
  'personal_plan_block',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id'),
    title: text('title').notNull().default(''),
    kind: text('kind').$type<'task' | 'focus' | 'break' | 'travel' | 'other'>().notNull(),
    startAt: ts('start_at').notNull(),
    endAt: ts('end_at').notNull(),
    zone: text('zone').notNull(),
    state: text('state').$type<PlanBlockState>().notNull().default('planned'),
    reason: text('reason'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('personal_plan_block_owner_time').on(t.userId, t.startAt),
    check(
      'personal_plan_block_duration',
      sql`${t.endAt}>${t.startAt} and ${t.endAt}<=${t.startAt}+interval '24 hours'`,
    ),
  ],
);
export const planConnection = pgTable(
  'personal_calendar_connection',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<PlanProvider>().notNull(),
    identity: text('identity').notNull(),
    name: text('name').notNull(),
    account: text('account').notNull(),
    secret: text('secret').notNull(),
    paused: boolean('paused').notNull().default(false),
    version: integer('version').notNull().default(1),
    generation: integer('generation').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('personal_calendar_connection_identity').on(t.userId, t.provider, t.identity)],
);
export const planSource = pgTable(
  'personal_calendar_source',
  {
    id: uuid('id').primaryKey(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => planConnection.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull().default('#426aa8'),
    zone: text('zone').notNull().default('Europe/Berlin'),
    enabled: boolean('enabled').notNull().default(false),
    display: text('display').$type<PlanDisplay>().notNull().default('details'),
    blocksTime: boolean('blocks_time').notNull().default(true),
    allDayPolicy: text('all_day_policy').$type<'provider' | 'hint' | 'busy'>().notNull().default('provider'),
    useBuffer: boolean('use_buffer').notNull().default(true),
    health: text('health').$type<PlanHealth>().notNull().default('connecting'),
    checkedAt: ts('checked_at'),
    error: text('error'),
    version: integer('version').notNull().default(1),
    generation: integer('generation').notNull().default(1),
    nextSyncAt: ts('next_sync_at').notNull().defaultNow(),
    leaseUntil: ts('lease_until'),
    leaseId: uuid('lease_id'),
    attempts: integer('attempts').notNull().default(0),
    fromDay: text('from_day'),
    toDay: text('to_day'),
    requestedFrom: text('requested_from'),
    requestedTo: text('requested_to'),
    /** Atomarer normalisierter Fenstersnapshot; niemals rohe Providerantworten speichern. */
    occurrences: jsonb('occurrences').$type<PlanOccurrence[]>().notNull().default([]),
    syncState: jsonb('sync_state').$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [
    uniqueIndex('personal_calendar_source_identity').on(t.connectionId, t.externalId),
    index('personal_calendar_source_due').on(t.enabled, t.nextSyncAt),
  ],
);
export const planOAuth = pgTable('personal_calendar_oauth', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'google' | 'microsoft'>().notNull(),
  secret: text('secret').notNull(),
  expiresAt: ts('expires_at').notNull(),
});
export const planMutation = pgTable(
  'personal_plan_mutation',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    opId: text('op_id').notNull(),
    hash: text('hash').notNull(),
    result: jsonb('result'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.opId] })],
);
