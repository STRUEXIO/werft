import { describe, expect, it } from 'vitest';
import { applyOperators, period , hasOperators } from './operators.js';

const today = new Date(2026, 11, 10); // Thursday, 10 Dec 2026
const people = [{ id: 'u1', name: 'Anna Berg' }, { id: 'u2', name: 'Ben Kurz' }];

describe('Search operators (0.312)', () => {
  it('Type, condition, person, due date – the rest remains the search text', () => {
    expect(applyOperators('typ:aufgabe zuständig:ich status:offen fällig:diese-woche Flyer', today)).toEqual({
      q: 'Flyer',
      used: 4,
      patch: { kind: 'task', person: 'me', relation: 'responsible', state: 'open', dateField: 'due', from: '2026-12-07', to: '2026-12-13' },
    });
  });
  it('in English, names created by', () => {
    expect(applyOperators('type:page from:anna updated:today', today, people).patch).toEqual({ kind: 'page', person: 'u1', relation: 'created', dateField: 'updated', from: '2026-12-10', to: '2026-12-10' });
    expect(applyOperators('assignee:ben', today, people).patch).toMatchObject({ person: 'u2', relation: 'responsible' });
  });
  it('Overdue = until yesterday and open', () => {
    expect(applyOperators('fällig:überfällig', today).patch).toEqual({ dateField: 'due', from: undefined, to: '2026-12-09', state: 'open' });
  });
  it('Unknown remains text, quotes remain together', () => {
    expect(applyOperators('foo:bar typ:quatsch "Stand 14" http://x.de', today)).toEqual({ q: 'foo:bar typ:quatsch "Stand 14" http://x.de', patch: {}, used: 0 });
    expect(applyOperators('zuständig:niemand', today, people).used).toBe(0);
  });
  it('Periods', () => {
    expect(period('nächste-woche', today)).toEqual(['2026-12-14', '2026-12-20']);
    expect(period('dieser-monat', today)).toEqual(['2026-12-01', '2026-12-31']);
    expect(period('2027-01-05', today)).toEqual(['2027-01-05', '2027-01-05']);
    expect(period('irgendwann', today)).toBeNull();
  });
});

describe('hasOperators (0.313)', () => {
  it('Only recognizes known operators', () => {
    expect(hasOperators('typ:aufgabe Bericht')).toBe(true);
    expect(hasOperators('fällig:diese-woche')).toBe(true);
    expect(hasOperators('Zuständig:Anna')).toBe(true);
    expect(hasOperators('https://example.org Termin 10:30')).toBe(false);
    expect(hasOperators('Bericht')).toBe(false);
  });
});
