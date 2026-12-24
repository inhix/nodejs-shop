const KYIV = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Kyiv',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** How far Kyiv's clock is ahead of UTC at `instant`, in milliseconds. */
function kyivOffset(instant: number): number {
  const parts = Object.fromEntries(
    KYIV.formatToParts(instant).map((part) => [part.type, Number(part.value)]),
  );
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  return Date.UTC(year, month - 1, day, hour, minute, second) - instant;
}

/** `2026-12-24`, a real date from this century; what a date field sends. */
export function isDay(value: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/**
 * The moment a day starts in Kyiv, `daysLater` days after `day` (`YYYY-MM-DD`), as the API takes
 * it. The container's own clock is UTC, so "today's orders" must not start at 02:00. Kyiv changes
 * its clocks at 03:00 and 04:00, so midnight always exists once.
 */
export function startOfKyivDay(day: string, daysLater = 0): string {
  const midnightUtc = Date.parse(`${day}T00:00:00Z`) + daysLater * 24 * 60 * 60 * 1000;
  // The offset just before midnight UTC is still the offset at Kyiv's midnight (22:00 or 21:00 UTC).
  const start = midnightUtc - kyivOffset(midnightUtc - 3 * 60 * 60 * 1000);
  return new Date(start).toISOString();
}

/** The day it is in Kyiv at a moment, as a date field holds it. */
export function kyivDayOf(at: string): string {
  const instant = Date.parse(at);
  return new Date(instant + kyivOffset(instant)).toISOString().slice(0, 10);
}
