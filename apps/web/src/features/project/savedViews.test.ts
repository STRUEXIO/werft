import { describe, expect, it } from 'vitest';
import { BLANK, fromPrefs, sameFilters, toPrefs } from './savedViews.js';

describe('Saved views (P25)', () => {
  it('“me” becomes your own person when you open it and “me” when you save it again', () => {
    const p = toPrefs({ assignee: 'me', due: 'overdue' }, 'u1');
    expect(p).toEqual({ ...BLANK, assignee: 'u1', due: 'overdue' });
    expect(fromPrefs(p, 'u1')).toEqual({ assignee: 'me', due: 'overdue' });
    expect(fromPrefs({ ...BLANK, assignee: 'u2' }, 'u1')).toEqual({ assignee: 'u2' });
  });
  it('only the preset is stored; comparison across all filters', () => {
    expect(fromPrefs(BLANK, 'u1')).toEqual({});
    expect(sameFilters(toPrefs({ milestones: true }, 'u'), { ...BLANK, milestones: true })).toBe(true);
    expect(sameFilters(toPrefs({}, 'u'), { ...BLANK, done: true })).toBe(false);
  });
});
