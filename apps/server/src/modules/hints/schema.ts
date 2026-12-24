import { jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import type { DisplayPrefs } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { ts } from '../../platform/db/types.js';

/**
 * Notes and introductions per person (briefing “Jobby at Work” AF08/AF10): what has already been done or
 * deliberately rejected, so that it does not come back on every visit – across devices. No behavior protocol:
 * only keys and status, no time series. Key `_tips` = product tips from.
 */
export const userHint = pgTable(
  'user_hint',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    /** done | dismissed | off */
    state: text('state').$type<'done' | 'dismissed' | 'off'>().notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/**
 * 0.151 (ADR 0153): personal representation (light/dark/system, density, movement) – across devices. The
 * browser also remembers the value locally so that it applies before the first drawing.
 */
export const userDisplay = pgTable('user_display', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  theme: text('theme').$type<DisplayPrefs['theme']>().notNull(),
  density: text('density').$type<DisplayPrefs['density']>().notNull(),
  motion: text('motion').$type<DisplayPrefs['motion']>().notNull(),
  toolbar: text('toolbar').$type<DisplayPrefs['toolbar']>().notNull().default('auto'),
  /** ADR 0246: insight strips on/off and hidden tools */
  insights: text('insights').$type<DisplayPrefs['insights']>().notNull().default('on'),
  /** ADR 0248: lively or calm look */
  style: text('style').$type<DisplayPrefs['style']>().notNull().default('lively'),
  /** ADR 0373: project pages fitted or full width */
  width: text('width').$type<NonNullable<DisplayPrefs['width']>>().notNull().default('fit'),
  insightsHidden: jsonb('insights_hidden').$type<DisplayPrefs['insightsHidden']>().notNull().default([]),
  /** ADR 0359: detail views as side panel or full screen, per kind */
  details: jsonb('details').$type<NonNullable<DisplayPrefs['details']>>().notNull().default({}),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
