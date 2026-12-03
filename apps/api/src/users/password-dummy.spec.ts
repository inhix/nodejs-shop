import { describe, expect, it, vi } from 'vitest';

import { verifyAgainstDummy } from './password.js';

// The first Argon2 hash fails (as on a momentary out-of-memory error); later ones work.
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const real = await importOriginal<typeof Argon2>();
  let failed = false;
  return {
    ...real,
    hash: vi.fn((...args: Parameters<typeof real.hash>) => {
      if (!failed) {
        failed = true;
        return Promise.reject(new Error('out of memory'));
      }
      return real.hash(...args);
    }),
  };
});

import type * as Argon2 from '@node-rs/argon2';

describe('verifyAgainstDummy', () => {
  it('builds the dummy hash again after a failure, instead of failing forever (#95)', async () => {
    // A cached failure would answer every unknown email with 500 and known ones with 401,
    // which tells an attacker which emails have accounts.
    await expect(verifyAgainstDummy('some guess')).rejects.toThrow('out of memory');
    await expect(verifyAgainstDummy('some guess')).resolves.toBeUndefined();
    await expect(verifyAgainstDummy('another guess')).resolves.toBeUndefined();
  });
});
