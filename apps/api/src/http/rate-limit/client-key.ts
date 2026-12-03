import { isIPv4, isIPv6 } from 'node:net';

/**
 * The client a per-IP limit counts (#98). IPv4 addresses count as they are. An IPv4 address
 * written as IPv6 (`::ffff:203.0.113.7`) counts as that IPv4 address. Any other IPv6 address
 * counts by its /64 network: one customer is usually given a whole /64, so counting single
 * addresses would give them 2^64 fresh limits. express-rate-limit, Cloudflare and AWS WAF
 * aggregate IPv6 the same way.
 */
export function clientKey(ip: string): string {
  if (isIPv4(ip) || !isIPv6(ip)) return ip;
  const groups = ipv6Groups(ip);
  const isMappedIpv4 = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isMappedIpv4) {
    const [high = 0, low = 0] = groups.slice(6);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
}

/** The eight 16-bit groups of a valid IPv6 address (`::`, embedded IPv4 and zones allowed). */
function ipv6Groups(ip: string): number[] {
  let address = ip.split('%')[0] ?? ip;
  const tail: number[] = [];
  const embedded = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (embedded !== null) {
    const [a, b, c, d] = embedded.slice(1).map(Number) as [number, number, number, number];
    tail.push((a << 8) | b, (c << 8) | d);
    address = address.slice(0, embedded.index);
    if (address.endsWith(':') && !address.endsWith('::')) address = address.slice(0, -1);
  }
  const [head = '', rest] = address.split('::');
  const parse = (part: string) => (part === '' ? [] : part.split(':').map((h) => parseInt(h, 16)));
  const before = parse(head);
  const after = rest === undefined ? [] : parse(rest);
  const zeros = Array.from({ length: 8 - tail.length - before.length - after.length }, () => 0);
  return [...before, ...(rest === undefined ? [] : zeros), ...after, ...tail];
}
