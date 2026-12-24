import { describe, expect, it } from 'vitest';
import { nextMonday } from './dayActions.js';

describe('My day: postpone (0.205.0)', () => {
  it('“Next Monday” is always the Monday of the coming week, on Sundays tomorrow', () => {
    expect(nextMonday('2026-11-23')).toBe('2026-11-30'); // Monday next Monday
    expect(nextMonday('2026-11-21')).toBe('2026-11-23'); // Saturday
    expect(nextMonday('2026-11-22')).toBe('2026-11-23'); // Sunday
    expect(nextMonday('2026-12-31')).toBe('2027-01-04'); // on the turn of the year
  });
});
