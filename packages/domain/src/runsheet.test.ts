import { describe, expect, it } from 'vitest';
import { fromMinutes, minutesOnDay, planRunSheet, type RunRowLike } from './runsheet.js';

const row = (id: string, minutes: number, fixed: string | null = null, kind: 'item' | 'section' = 'item'): RunRowLike => ({ id, kind, minutes, fixed });

describe('Minutes Directed (ADR 0342)', () => {
  const rows = [row('s', 0, null, 'section'), row('a', 30), row('b', 15), row('c', 20, '14:00'), row('d', 10)];
  it('calculates the beginning and end of the duration and fixed times', () => {
    const p = planRunSheet('13:00', rows);
    expect(p.rows.map((r) => [r.id, r.start && fromMinutes(r.start)])).toEqual([['s', null], ['a', '13:00'], ['b', '13:30'], ['c', '14:00'], ['d', '14:20']]);
    expect(fromMinutes(p.end)).toBe('14:30');
    expect(p.rows.every((r) => r.overlap === 0)).toBe(true);
  });
  it('Reports overlap with fixed time', () => {
    const p = planRunSheet('13:00', [row('a', 90), row('c', 20, '14:00')]);
    expect(p.rows[1]).toMatchObject({ overlap: 30 });
  });
  it('Live: Delay, remaining time and preview of the following points', () => {
    const live = { currentId: 'b', startedAt: '2026-06-20T11:40:00Z', log: [{ rowId: 'a', at: '2026-06-20T11:02:00Z' }, { rowId: 'b', at: '2026-06-20T11:40:00Z' }], finishedAt: null };
    // Berlin = UTC+2 → b began 13:40 (planned 13:30), 15 min → ends 13:55; now 13:50
    const p = planRunSheet('13:00', rows, { state: live, day: '2026-06-20', zone: 'Europe/Berlin', now: new Date('2026-06-20T11:50:00Z') });
    expect(p).toMatchObject({ currentId: 'b', nextId: 'c', delay: 10, remaining: 5 });
    const by = Object.fromEntries(p.rows.map((r) => [r.id, r]));
    expect(by.a).toMatchObject({ state: 'done', expected: 13 * 60 + 2 });
    // c has a fixed 14:00 and stays there; d follows c
    expect(by.c).toMatchObject({ state: 'later', expected: 14 * 60 });
    expect(by.d!.expected).toBe(14 * 60 + 20);
    // overrun: now 14:10 → c can start 14:10 at the earliest
    const late = planRunSheet('13:00', rows, { state: live, day: '2026-06-20', zone: 'Europe/Berlin', now: new Date('2026-06-20T12:10:00Z') });
    expect(late).toMatchObject({ delay: 25, remaining: -15 });
    expect(late.rows.find((r) => r.id === 'c')!.expected).toBe(14 * 60 + 10);
  });
  it('Sample on another day: counted from the day of take-off', () => {
    const live = { currentId: 'a', startedAt: '2026-05-02T11:05:00Z', log: [{ rowId: 'a', at: '2026-05-02T11:05:00Z' }], finishedAt: null };
    const p = planRunSheet('13:00', rows, { state: live, day: '2026-06-20', zone: 'Europe/Berlin', now: new Date('2026-05-02T11:10:00Z') });
    expect(p).toMatchObject({ currentId: 'a', delay: 5, remaining: 25 });
  });
  it('fixed time after midnight belongs to the next day', () => {
    const p = planRunSheet('22:00', [row('party', 110), row('snack', 30, '00:30')]);
    expect(p.rows[1]).toMatchObject({ start: 1440 + 30, overlap: 0 });
  });
  it('Minutes over midnight', () => {
    expect(minutesOnDay('2026-06-20T23:30:00Z', '2026-06-20', 'Europe/Berlin')).toBe(1440 + 90);
  });
});
