import { describe, it, expect } from 'vitest';
import {
  calculatePlanDay,
  defaultPlanPrefs,
  mergePlanIntervals,
  planZonedTimes,
  planMidnight,
  subtractPlanIntervals,
  type PlanItem,
} from './planning.js';
describe('Persönliche Planung', () => {
  it('vereinigt Überschneidungen und erhält halboffene Grenzen', () => {
    expect(
      mergePlanIntervals([
        { start: 0, end: 30 },
        { start: 20, end: 60 },
        { start: 60, end: 90 },
      ]),
    ).toEqual([{ start: 0, end: 90 }]);
    expect(
      subtractPlanIntervals(
        [{ start: 0, end: 180 }],
        [
          { start: 0, end: 30 },
          { start: 20, end: 60 },
          { start: 90, end: 120 },
        ],
      ),
    ).toEqual([
      { start: 60, end: 90 },
      { start: 120, end: 180 },
    ]);
  });
  it('weist Zeitlücken ab und bietet beide Herbstzeiten', () => {
    expect(planZonedTimes('2026-03-29', '02:30', 'Europe/Berlin')).toEqual([]);
    expect(planZonedTimes('2026-10-25', '02:30', 'Europe/Berlin')).toEqual([
      '2026-10-25T00:30:00.000Z',
      '2026-10-25T01:30:00.000Z',
    ]);
    expect((planMidnight('2026-03-30', 'Europe/Berlin') - planMidnight('2026-03-29', 'Europe/Berlin')) / 3600000).toBe(
      23,
    );
  });
  it('zeigt bei fehlenden Quellen niemals freie Lücken', () => {
    const prefs = { ...defaultPlanPrefs(), confirmed: true };
    expect(calculatePlanDay('2026-11-03', prefs, [], false, Date.parse('2026-11-02')).gaps).toEqual([]);
  });
  it('rechnet verborgene Belegung mit, ohne Fristen zu erfinden', () => {
    const prefs = { ...defaultPlanPrefs('UTC'), confirmed: true, windows: { '2': [{ start: '09:00', end: '12:00' }] } };
    const event = (id: string, start: string, end: string): PlanItem => ({
      id,
      kind: 'external',
      title: 'Belegt',
      start: `2026-11-03T${start}:00Z`,
      end: `2026-11-03T${end}:00Z`,
      startDay: null,
      endDay: null,
      busy: true,
      hidden: true,
      context: 'Privat',
      color: '#000000',
    });
    const d = calculatePlanDay(
      '2026-11-03',
      prefs,
      [event('a', '09:00', '09:30'), event('b', '09:20', '10:00'), event('c', '10:30', '11:00')],
      true,
      Date.parse('2026-11-02'),
    );
    expect(d.busyMinutes).toBe(90);
    expect(d.freeMinutes).toBe(90);
    expect(d.gaps.map((g) => g.minutes)).toEqual([30, 60]);
  });
  it('bietet heute keine vergangenen Minuten an', () => {
    const prefs = { ...defaultPlanPrefs('UTC'), confirmed: true };
    const d = calculatePlanDay('2026-11-03', prefs, [], true, Date.parse('2026-11-03T09:12:00Z'));
    expect(d.gaps[0]?.start).toBe('2026-11-03T09:15:00.000Z');
  });
});
