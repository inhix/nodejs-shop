import { hash } from '@node-rs/argon2';
import { describe, expect, it } from 'vitest';

import { hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from './password.js';

describe('passwords', () => {
  it('are hashed with Argon2id, m=19 MiB, t=2, p=1', async () => {
    const stored = await hashPassword('correct horse battery staple');
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(needsRehash(stored)).toBe(false);
  });

  it('verify only the right password', async () => {
    const stored = await hashPassword('correct horse battery staple');
    expect(await verifyPassword(stored, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(stored, 'Correct horse battery staple')).toBe(false);
  });

  it('match however the same characters are composed (NFKC)', async () => {
    // "й" as one code point, and as "и" + combining breve.
    const stored = await hashPassword('мій пароль й');
    expect(await verifyPassword(stored, 'мій пароль й')).toBe(true);
  });

  it('need rehashing when made with weaker parameters', async () => {
    const weak = await hash('old password', { memoryCost: 4096, timeCost: 1, parallelism: 1 });
    expect(needsRehash(weak)).toBe(true);
  });

  it('can be checked against a dummy hash without matching anything', async () => {
    await expect(verifyAgainstDummy('anything')).resolves.toBeUndefined();
  });
});
