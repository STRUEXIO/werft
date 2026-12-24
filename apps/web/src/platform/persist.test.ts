import { describe, expect, it } from 'vitest';
import { accountChanged } from './persist.js';

const me = (id: string) => ({ user: { id } });

describe('accountChanged', () => {
  it('ignoriert andere Anfragen unter „me“ (Push-Einstellungen ohne user)', () => {
    expect(accountChanged(['me', 'notify'], { devices: [], vapidKey: 'x' }, 'u1')).toBe(false);
    expect(accountChanged(['me', 'hints'], null, 'u1')).toBe(false);
  });
  it('erkennt Abmelden und Kontowechsel', () => {
    expect(accountChanged(['me'], null, 'u1')).toBe(true);
    expect(accountChanged(['me'], me('u2'), 'u1')).toBe(true);
  });
  it('dieselbe Person oder noch kein Stand: nichts verwerfen', () => {
    expect(accountChanged(['me'], me('u1'), 'u1')).toBe(false);
    expect(accountChanged(['me'], me('u1'), null)).toBe(false);
  });
});
