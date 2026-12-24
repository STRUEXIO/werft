import { describe, expect, it } from 'vitest';
import { publicAddress } from './egress.js';

describe('egress policy', () => {
  it.each([
    '127.0.0.1', '10.0.0.1', '172.16.1.2', '192.168.1.1', '100.64.1.1', '169.254.169.254', '0.0.0.0', '224.0.0.1',
    '255.255.255.255', '198.18.0.1', '192.0.0.8', '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', '2001:db8::1',
    // spellings WHATWG URL parsing produces for internal IPv4 targets
    '::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:c0a8:10a', '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001::1',
    '[::1]', 'localhost', '', 'not-an-ip',
  ])('rejects %s', (ip) => expect(publicAddress(ip)).toBe(false));

  it.each(['8.8.8.8', '1.1.1.1', '217.160.0.1', '2a00:1450:4001:80b::200e', '[2606:4700::1111]'])('allows %s', (ip) =>
    expect(publicAddress(ip)).toBe(true),
  );

  it('rejects hosts of URLs that spell internal IPv4 as IPv6', () => {
    for (const url of ['http://[::ffff:127.0.0.1]:3000/', 'http://[::ffff:192.168.1.10]/', 'http://[::127.0.0.1]/'])
      expect(publicAddress(new URL(url).hostname)).toBe(false);
  });
});
