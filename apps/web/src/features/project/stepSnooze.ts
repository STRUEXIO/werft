import { addDays } from '@werft/domain';

/**
 * Approval 0.58 F05: “Reset until tomorrow” – the local calendar day on which the step appears again
 * (excluding: today < re-view day = hidden). Days are counted as calendar days, never as 24 hours – so it is
 * also true at the end of the month and at the time change.
 */
export const showAgainOn = (today: string) => addDays(today, 1);
export const isSnoozed = (againOn: string, today: string) => today < againOn;

/** Milliseconds until the next local midnight (time change: the day has 23 or 25 hours) */
export function msToLocalMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return next.getTime() - now.getTime();
}
