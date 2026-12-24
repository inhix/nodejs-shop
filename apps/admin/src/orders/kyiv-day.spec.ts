import { describe, expect, it } from 'vitest';

import { isDay, startOfKyivDay } from './kyiv-day';

describe('startOfKyivDay', () => {
  it.each([
    ['winter time, UTC+2', '2026-12-24', '2026-12-23T22:00:00.000Z'],
    ['summer time, UTC+3', '2026-07-01', '2026-06-30T21:00:00.000Z'],
    // Clocks go forward at 03:00 on 29 March 2026 and back at 04:00 on 25 October 2026.
    ['the day the clocks go forward', '2026-03-29', '2026-03-28T22:00:00.000Z'],
    ['the day after', '2026-03-30', '2026-03-29T21:00:00.000Z'],
    ['the day the clocks go back', '2026-10-25', '2026-10-24T21:00:00.000Z'],
    ['the day after', '2026-10-26', '2026-10-25T22:00:00.000Z'],
  ])('%s: %s', (_case, day, instant) => {
    expect(startOfKyivDay(day)).toBe(instant);
  });

  it('counts later days across a month, a year and a clock change', () => {
    expect(startOfKyivDay('2026-12-31', 1)).toBe(startOfKyivDay('2027-01-01'));
    expect(startOfKyivDay('2026-03-29', 1)).toBe(startOfKyivDay('2026-03-30'));
  });
});

describe('isDay', () => {
  it('takes real dates of this century only', () => {
    expect(isDay('2028-02-29')).toBe(true);
    for (const value of ['2026-02-29', '2026-13-01', '0026-12-24', '24.12.2026', '2026-12-24T00']) {
      expect(isDay(value), value).toBe(false);
    }
  });
});
