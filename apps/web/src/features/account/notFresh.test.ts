import { describe, expect, it } from 'vitest';
import { notFresh } from './LoginMethods.js';

describe('notFresh', () => {
  it('erkennt die Better-Auth-Meldung über Code oder Text', () => {
    expect(notFresh({ code: 'SESSION_NOT_FRESH' })).toBe(true);
    expect(notFresh({ message: 'Session is not fresh' })).toBe(true);
  });
  it('andere Fehler bleiben Fehler', () => {
    expect(notFresh({ code: 'UNAUTHORIZED', message: 'nope' })).toBe(false);
    expect(notFresh(null)).toBe(false);
  });
});
