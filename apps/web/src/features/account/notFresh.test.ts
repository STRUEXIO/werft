import { describe, expect, it } from 'vitest';
import { notFresh } from './LoginMethods.js';

describe('notFresh', () => {
  it('recognizes the Better-Auth message via code or text', () => {
    expect(notFresh({ code: 'SESSION_NOT_FRESH' })).toBe(true);
    expect(notFresh({ message: 'Session is not fresh' })).toBe(true);
  });
  it('Other errors remain errors', () => {
    expect(notFresh({ code: 'UNAUTHORIZED', message: 'nope' })).toBe(false);
    expect(notFresh(null)).toBe(false);
  });
});
