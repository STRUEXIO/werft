import { describe, expect, it } from 'vitest';
import { groupOf } from './MyDayPage.js';

// Monday, 26.10.2026
const now = '2026-10-26';
const g = (dueDate: string | null, pinned = false) => groupOf({ dueDate, pinned }, now);

describe('My Day: Date Groups', () => {
  it('ordered by event; pre-referenced is in focus (briefing AF16), even if overdue', () => {
    expect(g('2026-10-25')).toBe('overdue');
    expect(g('2026-10-25', true)).toBe('focus');
    expect(g('2026-10-26')).toBe('today');
    expect(g(null, true)).toBe('focus');
    expect(g('2026-11-20', true)).toBe('focus');
    expect(g('2026-11-01')).toBe('week'); // Sunday
    expect(g('2026-11-02')).toBe('nextWeek'); // Monday
    expect(g('2026-11-08')).toBe('nextWeek');
    expect(g('2026-11-09')).toBe('later');
    expect(g(null)).toBe('none');
  });
  it('earmarked for tomorrow: only from tomorrow in focus', () => {
    expect(groupOf({ dueDate: null, pinned: true, pinnedFor: '2026-10-27' }, now)).toBe('none');
    expect(groupOf({ dueDate: null, pinned: true, pinnedFor: '2026-10-27' }, '2026-10-27')).toBe('focus');
  });
  it('Sunday is “this week” only today', () => {
    expect(groupOf({ dueDate: '2026-11-02', pinned: false }, '2026-11-01')).toBe('nextWeek');
  });
});
