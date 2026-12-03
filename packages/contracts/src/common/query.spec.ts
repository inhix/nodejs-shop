import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { paginationQuerySchema } from './pagination.js';
import { queryInteger } from './query.js';

const price = queryInteger(z.int().min(0).max(1_000));

describe('queryInteger', () => {
  it('reads plain digits as a number, then applies the schema', () => {
    expect(price.parse('250')).toBe(250);
    expect(price.parse('0')).toBe(0);
    expect(price.safeParse('1001').success).toBe(false);
  });

  it.each(['0x10', '1e1', ' 5', '5 ', '', '-1', '1.5', '+5', '5abc', '1'.repeat(16)])(
    'refuses %j, which z.coerce.number() would have turned into a number (#102)',
    (value) => {
      expect(price.safeParse(value).success).toBe(false);
    },
  );

  it('keeps a default for a missing value', () => {
    expect(paginationQuerySchema.parse({}).limit).toBe(20);
    expect(paginationQuerySchema.parse({ limit: '5' }).limit).toBe(5);
    expect(paginationQuerySchema.safeParse({ limit: '0x10' }).success).toBe(false);
  });
});
