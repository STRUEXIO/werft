import { describe, expect, it } from 'vitest';
import { BLANK, fromPrefs, sameFilters, toPrefs } from './savedViews.js';

describe('Gespeicherte Ansichten (P25)', () => {
  it('„me“ wird beim Öffnen zur eigenen Person und beim Speichern wieder zu „me“', () => {
    const p = toPrefs({ assignee: 'me', due: 'overdue' }, 'u1');
    expect(p).toEqual({ ...BLANK, assignee: 'u1', due: 'overdue' });
    expect(fromPrefs(p, 'u1')).toEqual({ assignee: 'me', due: 'overdue' });
    expect(fromPrefs({ ...BLANK, assignee: 'u2' }, 'u1')).toEqual({ assignee: 'u2' });
  });
  it('nur Gesetztes wird gespeichert; Vergleich über alle Filter', () => {
    expect(fromPrefs(BLANK, 'u1')).toEqual({});
    expect(sameFilters(toPrefs({ milestones: true }, 'u'), { ...BLANK, milestones: true })).toBe(true);
    expect(sameFilters(toPrefs({}, 'u'), { ...BLANK, done: true })).toBe(false);
  });
});
