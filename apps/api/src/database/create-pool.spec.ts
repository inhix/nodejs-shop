import { describe, expect, it } from 'vitest';

import { createPool } from './database.module.js';

describe('createPool (#183 I5)', () => {
  it('gives up on a silent connection on the client side, and keeps connections alive', async () => {
    const pool = createPool('postgres://shop:unused@127.0.0.1:1/shop');
    try {
      // Above the server's 10 s statement_timeout, so that one normally ends a slow query.
      expect(pool.options).toMatchObject({
        statement_timeout: 10_000,
        query_timeout: 15_000,
        keepAlive: true,
        // Compiling catalog queries took longer than running them (#425 N4).
        options: '-c jit=off',
      });
    } finally {
      await pool.end();
    }
  });
});
