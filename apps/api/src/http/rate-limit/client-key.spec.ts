import { describe, expect, it } from 'vitest';

import { clientKey } from './client-key.js';

describe('clientKey', () => {
  it('counts IPv4 addresses as they are', () => {
    expect(clientKey('203.0.113.7')).toBe('203.0.113.7');
  });

  it('counts an IPv4 address written as IPv6 as that IPv4 address', () => {
    expect(clientKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientKey('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(clientKey('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('counts IPv6 addresses by their /64, however they are written', () => {
    const network = '2001:db8:85a3:42::/64';
    expect(clientKey('2001:db8:85a3:42::1')).toBe(network);
    expect(clientKey('2001:db8:85a3:42:ffff:ffff:ffff:fffe')).toBe(network);
    expect(clientKey('2001:0db8:85a3:0042:0000:0000:0000:0001')).toBe(network);
    expect(clientKey('2001:DB8:85A3:42::abcd')).toBe(network);
    expect(clientKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(clientKey('::1')).toBe('0:0:0:0::/64');
  });

  it('keeps different /64 networks apart', () => {
    expect(clientKey('2001:db8:85a3:42::1')).not.toBe(clientKey('2001:db8:85a3:43::1'));
  });

  it('leaves anything that is not an IP alone', () => {
    expect(clientKey('not-an-ip')).toBe('not-an-ip');
  });
});
