import { expect, test } from 'vitest';
import { compareWeeks } from './demand.js';

test('compares alternatives without booking either week', () => {
  const days = Array.from({ length: 14 }, (_, i) => ({ day: String(i), available: i % 7 < 4 ? 480 : 0, planned: i < 3 ? 480 : 0 }));
  expect(compareWeeks(days, 720).map(w => w.remaining)).toEqual([-240, 1200]);
  expect(compareWeeks(days, 0)).toEqual([]);
  expect(compareWeeks(days.slice(0, 6), 720)[0]?.remaining).toBeNull();
  expect(compareWeeks([{ day: '0', planned: 0, available: null }, ...days.slice(1)], 720)[0]?.remaining).toBeNull();
  days[7]!.planned = 540;
  expect(compareWeeks(days, 720)[1]?.conflict).toBe(true);
});
