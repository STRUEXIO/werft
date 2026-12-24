import { describe, expect, it } from 'vitest';
import type { Repeat } from '@werft/domain';
import { repeatToRrule, rruleToRepeat } from '../src/modules/caldav/rrule.js';

/** ADR 0371: Werft repeat rules ↔ RRULE – both directions, and rules without an exact counterpart */
describe('Wiederholung ↔ RRULE (ADR 0371)', () => {
  const cases: [Repeat, string][] = [
    [{ unit: 'day', interval: 1, basis: 'due' }, 'FREQ=DAILY'],
    [{ unit: 'day', interval: 3, basis: 'due' }, 'FREQ=DAILY;INTERVAL=3'],
    [{ unit: 'workday', interval: 1, basis: 'due' }, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    [{ unit: 'week', interval: 2, basis: 'due', weekdays: [1, 4] }, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'],
    [{ unit: 'month', interval: 1, basis: 'due', monthDays: [1, 15] }, 'FREQ=MONTHLY;BYMONTHDAY=1,15'],
    [{ unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 2, occurrence: 2 } }, 'FREQ=MONTHLY;BYDAY=2TU'],
    [{ unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 5, occurrence: 'last' } }, 'FREQ=MONTHLY;BYDAY=-1FR'],
    [{ unit: 'month', interval: 1, basis: 'due', monthEnd: 'last' }, 'FREQ=MONTHLY;BYMONTHDAY=-1'],
    [{ unit: 'month', interval: 1, basis: 'due', monthEnd: 'lastWorkday' }, 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'],
    [{ unit: 'year', interval: 1, basis: 'due', months: [3, 9] }, 'FREQ=YEARLY;BYMONTH=3,9'],
    [{ unit: 'week', interval: 1, basis: 'due', until: '2027-06-30' }, 'FREQ=WEEKLY;UNTIL=20270630'],
    [{ unit: 'day', interval: 1, basis: 'due', remaining: 10 }, 'FREQ=DAILY;COUNT=10'],
  ];
  it.each(cases)('%j ↔ %s', (repeat, rrule) => {
    expect(repeatToRrule(repeat)).toBe(rrule);
    expect(rruleToRepeat(rrule)).toEqual(repeat);
  });
  it('liest Apple-Varianten (UNTIL mit Uhrzeit, WKST, Kleinschreibung)', () => {
    expect(rruleToRepeat('FREQ=WEEKLY;INTERVAL=1;BYDAY=SA;WKST=MO')).toEqual({ unit: 'week', interval: 1, basis: 'due', weekdays: [6] });
    expect(rruleToRepeat('freq=daily;until=20270101T225959Z')).toEqual({ unit: 'day', interval: 1, basis: 'due', until: '2027-01-01' });
    expect(rruleToRepeat('FREQ=MONTHLY', ['20270115', '20270215'])).toEqual({ unit: 'month', interval: 1, basis: 'due', exceptions: ['2027-01-15', '2027-02-15'] });
  });
  it('was keine genaue Entsprechung hat, bleibt einzeln', () => {
    expect(repeatToRrule({ unit: 'workday', interval: 2, basis: 'due' })).toBeNull();
    expect(rruleToRepeat('FREQ=HOURLY')).toBeNull();
    expect(rruleToRepeat('FREQ=YEARLY;BYWEEKNO=20')).toBeNull();
    expect(rruleToRepeat('FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=2')).toBeNull();
    expect(rruleToRepeat('FREQ=DAILY;INTERVAL=0')).toBeNull();
  });
});
