import { afterEach, describe, expect, it } from 'vitest';
import { currentPolicy, invalidEntries, isTrusted, normalizeIp, resolveClientIp, setSettingsPolicy } from '../src/platform/clientip.js';

/** ADR 0285: proxy headers only from trusted proxies */
describe('Client address behind proxies (ADR 0285)', () => {
  const h = (o: Record<string, string>) => new Headers(o);
  const P = { trusted: 'private', header: 'x-forwarded-for' } as const;
  afterEach(() => {
    delete process.env.WERFT_TRUSTED_PROXIES;
    delete process.env.WERFT_CLIENT_IP_HEADER;
    setSettingsPolicy(null);
  });

  it('Normalizes addresses', () => {
    expect(normalizeIp('::ffff:10.1.2.3')).toBe('10.1.2.3');
    expect(normalizeIp('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(normalizeIp('1.2.3.4:8080')).toBe('1.2.3.4');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeIp('kein-ip')).toBeNull();
  });

  it('Recognizes areas', () => {
    for (const ip of ['127.0.0.1', '10.9.8.7', '172.18.0.3', '192.168.1.1', '100.100.1.1', '::1', 'fd12::5', '::ffff:172.20.0.2']) expect(isTrusted(ip, 'private')).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '2001:db8::1']) expect(isTrusted(ip, 'private')).toBe(false);
    expect(isTrusted('203.0.113.9', '203.0.113.0/24')).toBe(true);
    expect(isTrusted('203.0.114.9', '203.0.113.0/24')).toBe(false);
    expect(isTrusted('2001:db8:0:1::7', '2001:db8::/48')).toBe(true);
    expect(isTrusted('10.0.0.1', 'none')).toBe(false);
    expect(isTrusted('8.8.8.8', 'all')).toBe(true);
    expect(invalidEntries('private, 10.0.0.0/8, 1.2.3.4, 10.0.0.0/33, quatsch')).toEqual(['10.0.0.0/33', 'quatsch']);
  });

  it('Direct access from the Internet: Header is ignored', () => {
    expect(resolveClientIp(h({ 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '2.2.2.2', 'cf-connecting-ip': '3.3.3.3' }), '198.51.100.7', P)).toBe('198.51.100.7');
  });

  it('Behind trusted proxy: X-Forwarded-For from right, forward entries do not count', () => {
    expect(resolveClientIp(h({ 'x-forwarded-for': '198.51.100.7' }), '172.18.0.2', P)).toBe('198.51.100.7');
    // Client writes “1.1.1.1” in front of it, the proxy attaches the real address
    expect(resolveClientIp(h({ 'x-forwarded-for': '1.1.1.1, 198.51.100.7' }), '172.18.0.2', P)).toBe('198.51.100.7');
    // two proxy levels (cloud load distributor + Caddy in the internal network)
    expect(resolveClientIp(h({ 'x-forwarded-for': '198.51.100.7, 10.0.0.5' }), '172.18.0.2', P)).toBe('198.51.100.7');
    // without header: the proxy itself
    expect(resolveClientIp(h({}), '172.18.0.2', P)).toBe('172.18.0.2');
  });

  it('Other headers only on request', () => {
    expect(resolveClientIp(h({ 'cf-connecting-ip': '3.3.3.3', 'x-forwarded-for': '4.4.4.4' }), '10.0.0.1', P)).toBe('4.4.4.4');
    expect(resolveClientIp(h({ 'cf-connecting-ip': '3.3.3.3' }), '10.0.0.1', { trusted: 'private', header: 'cf-connecting-ip' })).toBe('3.3.3.3');
    expect(resolveClientIp(h({ 'x-forwarded-for': '4.4.4.4' }), '10.0.0.1', { trusted: 'none', header: 'x-forwarded-for' })).toBe('10.0.0.1');
  });

  it('Ambient variables win before management', () => {
    setSettingsPolicy({ trusted: '203.0.113.0/24', header: 'x-real-ip' });
    expect(currentPolicy()).toEqual({ trusted: '203.0.113.0/24', header: 'x-real-ip' });
    process.env.WERFT_TRUSTED_PROXIES = 'none';
    expect(currentPolicy()).toEqual({ trusted: 'none', header: 'x-real-ip' });
    process.env.WERFT_CLIENT_IP_HEADER = 'unsinn';
    expect(currentPolicy().header).toBe('x-real-ip');
  });
});
