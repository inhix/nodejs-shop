import { describe, expect, it } from 'vitest';

import { toTrustProxy } from '../../src/app.factory.js';

describe('TRUST_PROXY as Fastify sees it (ADR 0014)', () => {
  it('trusts nobody when unset, so X-Forwarded-For is ignored', () => {
    expect(toTrustProxy(undefined)).toBe(false);
  });

  it('trusts exactly the nearest N hops for a hop count', () => {
    const one = toTrustProxy(1);
    if (typeof one !== 'function') throw new Error('Expected a function');
    expect(one('10.0.0.1', 0)).toBe(true);
    // The hop before it is the client: trusting it would let a client forge its own IP.
    expect(one('10.0.0.1', 1)).toBe(false);

    const two = toTrustProxy(2);
    if (typeof two !== 'function') throw new Error('Expected a function');
    expect([0, 1, 2].map((hop) => two('10.0.0.1', hop))).toEqual([true, true, false]);
  });

  it('passes a list of addresses and ranges through', () => {
    expect(toTrustProxy(['10.0.0.0/16', '127.0.0.1'])).toEqual(['10.0.0.0/16', '127.0.0.1']);
  });
});
