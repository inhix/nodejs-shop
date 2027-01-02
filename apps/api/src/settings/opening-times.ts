import { WEEKDAYS } from '@shop/contracts';
import type { OpeningHours } from '@shop/contracts';

const MINUTE_MS = 60 * 1000;

const KYIV = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A moment on the clock in Kyiv: the day as `YYYY-MM-DD`, and minutes since midnight. */
function inKyiv(at: Date): { day: string; minutes: number } {
  const parts = new Map(KYIV.formatToParts(at).map(({ type, value }) => [type, value]));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? '';
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

/** When the shop opened today, if it is open at this moment; `null` while it is closed. */
export function openSince({ week, daysOff }: OpeningHours, at: Date): Date | null {
  const { day, minutes } = inKyiv(at);
  if (daysOff.some(({ from, to }) => from <= day && day <= to)) return null;
  // `getUTCDay` counts from Sunday.
  const weekday = WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];
  const time = weekday === undefined ? null : week[weekday];
  if (time === null) return null;
  const opened = minutesOf(time.opens);
  if (minutes < opened || minutes >= minutesOf(time.closes)) return null;
  const thisMinute = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;
  return new Date(thisMinute - (minutes - opened) * MINUTE_MS);
}
