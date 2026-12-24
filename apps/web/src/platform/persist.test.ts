import { describe, expect, it } from 'vitest';
import { accountChanged } from './persist.js';

const me = (id: string) => ({ user: { id } });

describe('accountChanged', () => {
  it('ignores other requests under “me” (push settings without user)', () => {
    expect(accountChanged(['me', 'notify'], { devices: [], vapidKey: 'x' }, 'u1')).toBe(false);
    expect(accountChanged(['me', 'hints'], null, 'u1')).toBe(false);
  });
  it('Detects log-out and change of account', () => {
    expect(accountChanged(['me'], null, 'u1')).toBe(true);
    expect(accountChanged(['me'], me('u2'), 'u1')).toBe(true);
  });
  it('same person or not yet a stand: do not reject anything', () => {
    expect(accountChanged(['me'], me('u1'), 'u1')).toBe(false);
    expect(accountChanged(['me'], me('u1'), null)).toBe(false);
  });
});
