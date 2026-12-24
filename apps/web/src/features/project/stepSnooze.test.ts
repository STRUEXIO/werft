import { describe, expect, it } from 'vitest';
import { todayIn } from '@werft/domain';
import { isSnoozed, msToLocalMidnight, showAgainOn } from './stepSnooze.js';

process.env.TZ = 'Europe/Berlin';
const day = (iso: string) => todayIn('Europe/Berlin', new Date(iso));

describe('Delay until tomorrow (approval 0.58 F05)', () => {
  it('postponed at noon on October 29th → again visible on October 30th', () => {
    const again = showAgainOn(day('2026-10-29T11:00:00Z'));
    expect(again).toBe('2026-10-30');
    expect(isSnoozed(again, day('2026-10-29T22:59:00Z'))).toBe(true); // 23:59 local time
    expect(isSnoozed(again, day('2026-10-29T23:00:00Z'))).toBe(false); // 00:00 local time 30.10.
    expect(isSnoozed(again, day('2026-10-30T10:00:00Z'))).toBe(false);
  });

  it('Reset shortly before midnight → a few minutes later visible again (next calendar day)', () => {
    const again = showAgainOn(day('2026-10-29T22:58:00Z'));
    expect(isSnoozed(again, day('2026-10-29T22:59:30Z'))).toBe(true);
    expect(isSnoozed(again, day('2026-10-29T23:00:30Z'))).toBe(false);
  });

  it('Monthly turnover and yearly turnover', () => {
    expect(showAgainOn('2026-10-31')).toBe('2026-11-01');
    expect(showAgainOn('2026-12-31')).toBe('2027-01-01');
  });

  it('Time change: Midnight remains Midnight (25-hour day on 25 October 2026)', () => {
    // 24.10. 12:00 local time (summer time) → midnight 25.10. = 12 hours
    expect(msToLocalMidnight(new Date('2026-10-24T10:00:00Z'))).toBe(12 * 3_600_000);
    // 25.10. 00:30 Local time (still summer time) → next midnight after 24.5 hours (clock is reset)
    expect(msToLocalMidnight(new Date('2026-10-24T22:30:00Z'))).toBe(24.5 * 3_600_000);
    // “Tomorrow” is the next calendar day.
    expect(showAgainOn(day('2026-10-24T22:30:00Z'))).toBe('2026-10-26');
  });
});
