/**
 * One policy for outgoing connections to addresses that people enter (webhooks, calendar accounts, later MCP and
 * embeds). Check every resolved address right before connecting; IP literals in a URL are not resolved by Node, so
 * check them too. Only global unicast is allowed: IPv4 in "unicast", IPv6 additionally inside 2000::/3. That also
 * rejects IPv4-mapped (`::ffff:7f00:1`), IPv4-compatible (`::7f00:1`), NAT64, 6to4 and Teredo spellings of internal
 * addresses, which WHATWG URL parsing produces from `[::ffff:127.0.0.1]`.
 */
import ipaddr from 'ipaddr.js';

const globalV6 = ipaddr.IPv6.parseCIDR('2000::/3');

export function publicAddress(address: string): boolean {
  try {
    const ip = ipaddr.process(address.replace(/^\[|\]$/g, ''));
    if (ip.range() !== 'unicast') return false;
    return ip.kind() === 'ipv4' || (ip as ipaddr.IPv6).match(globalV6);
  } catch {
    return false;
  }
}
