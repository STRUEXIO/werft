import { describe, it, expect } from 'vitest';
import { planningKey, sealPlan, openPlan, planPublicAddress, planEqual, planSafeLink } from './security.js';
describe('Private calendar access', () => {
  it('Encrypts and binds secrets to the person', () => {
    const key = planningKey('ab'.repeat(32)),
      encrypted = sealPlan({ password: 'private' }, key, 'alice');
    expect(encrypted).not.toContain('private');
    expect(openPlan(encrypted, key, 'alice')).toEqual({ password: 'private' });
    expect(() => openPlan(encrypted, key, 'bob')).toThrow();
    expect(() => openPlan(encrypted, planningKey('cd'.repeat(32)), 'alice')).toThrow();
  });
  it('denies missing and invalid keys', () => {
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
  ])('blocks internal target %s', (ip) => expect(planPublicAddress(ip)).toBe(false));
  it('Allows public targets and secure provider links', () => {
    expect(planPublicAddress('8.8.8.8')).toBe(true);
    expect(planSafeLink('https://user:password@example.com')).toBeNull();
    expect(planSafeLink('javascript:alert(1)')).toBeNull();
    expect(planSafeLink('https://calendar.google.com/')).toBe('https://calendar.google.com/');
  });
  it('Compares confirmations without exception in the case of foreign signs', () => {
    expect(planEqual('ä', 'a')).toBe(false);
    expect(planEqual('abc', 'abc')).toBe(true);
  });
});
