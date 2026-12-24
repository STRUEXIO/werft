import { describe, expect, it } from 'vitest';
import { leading, optionText, whenOf } from './PollsView.js';

describe('polls (ADR 0307)', () => {
  it('turns a draft into a date: no time = all day, no end = one hour later', () => {
    expect(whenOf({ day: '2027-02-04', start: '', end: '' })).toEqual({ allDay: true, startDay: '2027-02-04' });
    expect(whenOf({ day: '2027-02-04', start: '18:30', end: '' })).toEqual({ allDay: false, startDay: '2027-02-04', startTime: '18:30', endTime: '19:30' });
    expect(whenOf({ day: '2027-02-04', start: '23:30', end: '' })?.allDay).toBe(false);
    expect(whenOf({ day: '', start: '18:00', end: '19:00' })).toBeNull();
  });

  it('prefers the most yes, then maybe; hidden counts fall back to the first option', () => {
    const o = (id: string, yes: number | null, maybe: number | null) => ({ id, label: id, when: null, yes, maybe, no: 0 });
    expect(leading({ options: [o('a', 2, 0), o('b', 2, 1), o('c', 1, 3)] })).toBe('b');
    expect(leading({ options: [o('a', null, null), o('b', null, null)] })).toBe('a');
  });

  it('shows a date option with its note', () => {
    expect(optionText({ label: 'online', when: { allDay: true, startDay: '2027-02-06' } })).toMatch(/2027.*online$/);
    expect(optionText({ label: 'Motto 1', when: null })).toBe('Motto 1');
  });
});

describe('poll link (ADR 0308)', () => {
  it('remembers id and secret per link, ignores broken entries', async () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } };
    const { loadSaved } = await import('./PublicPoll.js');
    expect(loadSaved('abc')).toBeNull();
    store.set('werft:poll:abc', JSON.stringify({ voteId: 'v1', secret: 's'.repeat(32) }));
    expect(loadSaved('abc')).toEqual({ voteId: 'v1', secret: 's'.repeat(32) });
    store.set('werft:poll:abc', '{kaputt');
    expect(loadSaved('abc')).toBeNull();
  });
});
