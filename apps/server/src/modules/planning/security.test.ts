import { describe, it, expect } from 'vitest';
import { planningKey, sealPlan, openPlan, planPublicAddress, planEqual, planSafeLink } from './security.js';
describe('Private Kalenderzugänge', () => {
  it('verschlüsselt und bindet Geheimnisse an die Person', () => {
    const key = planningKey('ab'.repeat(32)),
      encrypted = sealPlan({ password: 'private' }, key, 'alice');
    expect(encrypted).not.toContain('private');
    expect(openPlan(encrypted, key, 'alice')).toEqual({ password: 'private' });
    expect(() => openPlan(encrypted, key, 'bob')).toThrow();
    expect(() => openPlan(encrypted, planningKey('cd'.repeat(32)), 'alice')).toThrow();
  });
  it('verweigert fehlende und ungültige Schlüssel', () => {
    expect(() => planningKey(undefined)).toThrow();
    expect(() => planningKey('short')).toThrow();
  });
  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '172.16.1.2',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    '0.0.0.0',
    '224.0.0.1',
  ])('sperrt internes Ziel %s', (ip) => expect(planPublicAddress(ip)).toBe(false));
  it('erlaubt öffentliche Ziele und sichere Providerlinks', () => {
    expect(planPublicAddress('8.8.8.8')).toBe(true);
    expect(planSafeLink('https://user:password@example.com')).toBeNull();
    expect(planSafeLink('javascript:alert(1)')).toBeNull();
    expect(planSafeLink('https://calendar.google.com/')).toBe('https://calendar.google.com/');
  });
  it('vergleicht Bestätigungen ohne Ausnahme bei fremden Zeichen', () => {
    expect(planEqual('ä', 'a')).toBe(false);
    expect(planEqual('abc', 'abc')).toBe(true);
  });
});
