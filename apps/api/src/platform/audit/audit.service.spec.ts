import { describe, expect, it } from 'vitest';

import { secretKeys } from './audit.service.js';

describe('secretKeys', () => {
  it('finds keys that look like secrets, nested ones included', () => {
    expect(
      secretKeys({
        role: { from: 'customer', to: 'staff' },
        passwordHash: { from: 'x', to: 'y' },
        nested: { apiKey: 'k', token_hash: 'h' },
      }),
    ).toEqual(['passwordHash', 'nested.apiKey', 'nested.token_hash']);
  });

  it('accepts ordinary changes', () => {
    expect(
      secretKeys({ role: { from: 'customer', to: 'staff' }, price: { from: 1, to: 2 } }),
    ).toEqual([]);
  });
});
