import { describe, expect, it } from 'vitest';
import { formatMinutes, parseDuration } from './timeShared.js';

describe('Continuous input (ADR 0085)', () => {
  it('h:mm, hours with comma/point, minutes', () => {
    expect(parseDuration('1:30')).toBe(90);
    expect(parseDuration('1,5')).toBe(90);
    expect(parseDuration('1.25 h')).toBe(75);
    expect(parseDuration('2')).toBe(120);
    expect(parseDuration('45 min')).toBe(45);
    expect(parseDuration('45m')).toBe(45);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('abc')).toBeNull();
    expect(formatMinutes(90)).toBe('1:30 h');
  });
});
