import { describe, expect, it } from 'vitest';
import { nextMonday } from './dayActions.js';

describe('Mein Tag: verschieben (0.205.0)', () => {
  it('„nächster Montag“ ist immer der Montag der kommenden Woche, sonntags der morgige', () => {
    expect(nextMonday('2026-11-23')).toBe('2026-11-30'); // Montag → nächster Montag
    expect(nextMonday('2026-11-21')).toBe('2026-11-23'); // Samstag
    expect(nextMonday('2026-11-22')).toBe('2026-11-23'); // Sonntag
    expect(nextMonday('2026-12-31')).toBe('2027-01-04'); // über den Jahreswechsel
  });
});
