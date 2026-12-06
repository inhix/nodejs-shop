import { describe, expect, it } from 'vitest';

import { isTrustedProxy, resolveRequestId } from './request-id.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it('reuses a well-formed ID from a trusted proxy', () => {
    expect(resolveRequestId('abc-123_X.y', true)).toBe('abc-123_X.y');
  });

  it('uses the first value when the header is repeated', () => {
    expect(resolveRequestId(['first', 'second'], true)).toBe('first');
  });

  it('never takes an ID from a client, only from a trusted proxy (#100)', () => {
    expect(resolveRequestId('chosen-by-the-client', false)).toMatch(UUID);
  });

  it.each([undefined, '', 'has space', 'line\nbreak', 'a'.repeat(129)])(
    'generates a UUID for %j',
    (header) => {
      expect(resolveRequestId(header, true)).toMatch(UUID);
    },
  );
});

describe('isTrustedProxy', () => {
  it('trusts no peer when TRUST_PROXY is unset', () => {
    expect(isTrustedProxy(undefined)('10.0.0.1')).toBe(false);
  });

  it('trusts the peer for a hop count, which is always the nearest proxy', () => {
    expect(isTrustedProxy(1)('203.0.113.9')).toBe(true);
  });

  it('trusts only listed addresses and ranges', () => {
    const trusted = isTrustedProxy(['10.0.0.0/16', '127.0.0.1', '2001:db8::/32']);
    expect(trusted('10.0.42.7')).toBe(true);
    expect(trusted('127.0.0.1')).toBe(true);
    expect(trusted('::ffff:127.0.0.1')).toBe(true);
    expect(trusted('2001:db8:1::5')).toBe(true);
    expect(trusted('10.1.0.1')).toBe(false);
    expect(trusted('203.0.113.9')).toBe(false);
    expect(trusted(undefined)).toBe(false);
  });
});
