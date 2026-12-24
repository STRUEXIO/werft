import { expect, it } from 'vitest';
import { sameTaskValue } from './taskConflict.js';

it('recognizes an acknowledged recurrence despite JSONB key ordering, without hiding other edits', () => {
  const own = { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 3 } };
  const acknowledged = { basis: 'due', monthWeek: { occurrence: 3, weekday: 3 }, interval: 1, unit: 'month' };
  expect(sameTaskValue(own, acknowledged)).toBe(true);
  expect(sameTaskValue(own, { ...acknowledged, monthWeek: { occurrence: 3, weekday: 5 } })).toBe(false);
  expect(sameTaskValue(['a', 'b'], ['b', 'a'])).toBe(false);
  expect(sameTaskValue(undefined, null)).toBe(true);
});
