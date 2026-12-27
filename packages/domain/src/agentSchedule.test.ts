import { expect, it } from 'vitest';
import { nextAgentStart } from './agentSchedule.js';

const sunday = { timeZone: 'Europe/Berlin', time: '02:30', weekdays: [0] };

it('skips a missing local Sunday and preserves the wall time the next week', () => {
  expect(nextAgentStart(sunday, new Date('2026-03-22T01:30Z')).toISOString()).toBe('2026-04-05T00:30:00.000Z');
});

it('runs only at the first occurrence of a repeated local time', () => {
  expect(nextAgentStart(sunday, new Date('2026-10-25T00:00Z')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  expect(nextAgentStart(sunday, new Date('2026-10-25T00:30Z')).toISOString()).toBe('2026-11-01T01:30:00.000Z');
});

it('selects weekdays in the configured zone across UTC date boundaries', () => {
  const rule = { timeZone: 'Asia/Kathmandu', time: '00:15', weekdays: [1, 3] };
  expect(nextAgentStart(rule, new Date('2026-12-27T18:00Z')).toISOString()).toBe('2026-12-27T18:30:00.000Z');
  expect(nextAgentStart(rule, new Date('2026-12-27T18:30Z')).toISOString()).toBe('2026-12-29T18:30:00.000Z');
});
