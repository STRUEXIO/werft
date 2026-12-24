import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { EventWhen, PollAnswer } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';
import { project } from '../projects/schema.js';

/** Abstimmungen und Terminfindung (ADR 0307) */
export const poll = pgTable(
  'poll',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    areaId: uuid('area_id'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    multiple: boolean('multiple').notNull().default(true),
    allowMaybe: boolean('allow_maybe').notNull().default(true),
    hideVotes: boolean('hide_votes').notNull().default(false),
    /** letzter Tag zum Abstimmen (einschließlich, Zone der Arbeitsgruppe) */
    deadline: date('deadline', { mode: 'string' }),
    state: text('state').notNull().default('open'),
    resultOptionId: uuid('result_option_id'),
    /** Termin, der beim Schließen angelegt wurde */
    eventId: uuid('event_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    version: integer('version').notNull().default(1),
    /** 0.301 (ADR 0308): abstimmen ohne Konto über diesen Link (null = aus) */
    linkToken: text('link_token'),
    /** 0.308: reminder before the deadline sent (once per deadline; cleared when the deadline changes) */
    remindedAt: ts('reminded_at'),
  },
  (t) => [
    index('poll_project_idx').on(t.projectId),
    uniqueIndex('poll_link_token_idx').on(t.linkToken),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
    check('poll_kind', sql`${t.kind} in ('dates', 'choice')`),
    check('poll_state', sql`${t.state} in ('open', 'closed')`),
  ],
);

export const pollOption = pgTable(
  'poll_option',
  {
    id: uuid('id').primaryKey(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => poll.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label'),
    when: jsonb('when').$type<EventWhen>(),
  },
  (t) => [index('poll_option_poll_idx').on(t.pollId)],
);

export const pollVote = pgTable(
  'poll_vote',
  {
    pollId: uuid('poll_id')
      .notNull()
      .references(() => poll.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    answers: jsonb('answers').$type<Record<string, PollAnswer>>().notNull(),
    comment: text('comment'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pollId, t.userId] })],
);

/** 0.301 (ADR 0308): Antworten ohne Konto über den Abstimmungslink – Name frei gewählt, Ändern nur mit Geheimnis */
export const pollLinkVote = pgTable(
  'poll_link_vote',
  {
    id: uuid('id').primaryKey(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => poll.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** sha256 des Geheimnisses, das nur der Browser der Person kennt */
    secretHash: text('secret_hash').notNull(),
    answers: jsonb('answers').$type<Record<string, PollAnswer>>().notNull(),
    comment: text('comment'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('poll_link_vote_poll_idx').on(t.pollId)],
);
