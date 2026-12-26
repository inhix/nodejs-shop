import { describe, expect, it } from 'vitest';

import { timeInputSchema } from './time.js';

describe('timeInputSchema (#581)', () => {
  it.each([
    ['2026-12-26T10:00:00Z', true],
    ['2026-12-26T10:00:00+02:00', true],
    ['0001-01-01T00:00:00Z', true],
    ['9999-12-31T23:59:59Z', true],
    ['0000-06-01T00:00:00Z', false],
    // In UTC it is still the year 0000, or already 10000.
    ['0001-01-01T00:00:00+02:00', false],
    ['9999-12-31T23:59:59-02:00', false],
    ['2026-12-26', false],
  ])('%s: %s', (time, accepted) => {
    expect(timeInputSchema.safeParse(time).success).toBe(accepted);
  });
});
