import { describe, expect, it } from 'vitest';

import { followOrderLink } from './order-link';
import type { OrderLinkResult } from './order-link';

async function follow(open: () => Promise<OrderLinkResult>) {
  const done: string[] = [];
  const result = await followOrderLink(open, {
    loadOrder: () => done.push('load'),
    dropToken: () => done.push('drop'),
  });
  return { result, done };
}

describe('followOrderLink', () => {
  it('loads the order the link opened', async () => {
    expect(await follow(() => Promise.resolve('opened'))).toEqual({
      result: 'opened',
      done: ['load'],
    });
  });

  it('takes a wrong token out of the address', async () => {
    expect(await follow(() => Promise.resolve('refused'))).toEqual({
      result: 'refused',
      done: ['drop'],
    });
  });

  it('keeps the token in the address while nobody can tell, so a reload works (#430 P7)', async () => {
    const kept = { result: 'unavailable', done: [] };
    expect(await follow(() => Promise.resolve('unavailable'))).toEqual(kept);
    expect(await follow(() => Promise.reject(new TypeError('Failed to fetch')))).toEqual(kept);
  });
});
