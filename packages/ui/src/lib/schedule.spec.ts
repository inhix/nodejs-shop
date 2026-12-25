import { describe, expect, it } from 'vitest';

import { scheduleLines, shortDayNames } from './schedule.js';

describe('scheduleLines', () => {
  it('groups runs of days with the same hours, Monday first', () => {
    expect(
      scheduleLines({
        Friday: '08:00-19:00',
        Monday: '08:00-21:00',
        Sunday: '08:00-19:00',
        Tuesday: '08:00-21:00',
        Saturday: '08:00-19:00',
        Thursday: '08:00-21:00',
        Wednesday: '08:00-21:00',
      }),
    ).toEqual([
      { from: 0, to: 3, hours: '08:00–21:00' },
      { from: 4, to: 6, hours: '08:00–19:00' },
    ]);
  });

  it('marks missing and dashed days as closed, and does not join across them', () => {
    expect(
      scheduleLines({ Monday: '09:00-18:00', Tuesday: '-', Wednesday: '09:00-18:00' }),
    ).toEqual([
      { from: 0, to: 0, hours: '09:00–18:00' },
      { from: 1, to: 1, hours: null },
      { from: 2, to: 2, hours: '09:00–18:00' },
      { from: 3, to: 6, hours: null },
    ]);
  });

  it('shows the same hours every day as one line', () => {
    const always = Object.fromEntries(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => [
        day,
        '00:00-23:59',
      ]),
    );
    expect(scheduleLines(always)).toEqual([{ from: 0, to: 6, hours: '00:00–23:59' }]);
  });
});

describe('shortDayNames', () => {
  it('names the days Monday first, in the language', () => {
    expect(shortDayNames('en')).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(shortDayNames('uk')[0]).toMatch(/^пн/i);
  });
});
