import type { OpeningHours } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { openSince } from './opening-times.js';

const workday = { opens: '09:00', closes: '18:00' };
const HOURS: OpeningHours = {
  week: {
    mon: workday,
    tue: workday,
    wed: workday,
    thu: workday,
    fri: workday,
    sat: { opens: '10:30', closes: '15:00' },
    sun: null,
  },
  daysOff: [{ from: '2027-01-06', to: '2027-01-07' }],
};
const since = (at: string) => openSince(HOURS, new Date(at))?.toISOString() ?? null;

describe('openSince (#820)', () => {
  it.each([
    ['as it opens', '2027-01-04T07:00:00Z', '2027-01-04T07:00:00.000Z'],
    ['during the day, whatever the second', '2027-01-04T12:34:56Z', '2027-01-04T07:00:00.000Z'],
    ['in the last minute', '2027-01-04T15:59:59Z', '2027-01-04T07:00:00.000Z'],
    ['on Saturday, with its own time', '2027-01-09T09:00:00Z', '2027-01-09T08:30:00.000Z'],
    ['in summer time', '2027-07-05T06:00:00Z', '2027-07-05T06:00:00.000Z'],
  ])('is open %s', (_when, at, opened) => {
    expect(since(at)).toBe(opened);
  });

  it.each([
    ['a minute too early', '2027-01-04T06:59:59Z'],
    ['from the minute it closes', '2027-01-04T16:00:00Z'],
    ['on Sunday', '2027-01-10T10:00:00Z'],
    ['on the first day off', '2027-01-06T10:00:00Z'],
    ['on the last day off', '2027-01-07T10:00:00Z'],
    // 23:30 in UTC on Sunday is Monday 01:30 in Kyiv.
    ['at night, by the day in Kyiv', '2027-01-03T23:30:00Z'],
  ])('is closed %s', (_when, at) => {
    expect(since(at)).toBeNull();
  });
});
