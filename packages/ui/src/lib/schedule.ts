import type { PickupPoint } from '@shop/contracts';

/** The carrier's day names, Monday first (the schedule's keys). */
const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

export interface ScheduleLine {
  /** Day indexes, Monday 0: one day, or the first and last of a run with the same hours. */
  readonly from: number;
  readonly to: number;
  /** `08:00–21:00`, or `null` for closed. */
  readonly hours: string | null;
}

/**
 * A pickup point's week grouped into runs of days with the same hours (#326), e.g. Monday to
 * Thursday 08:00–21:00, Friday to Sunday 08:00–19:00. Days the carrier leaves out, or marks
 * with `-`, are closed.
 */
export function scheduleLines(schedule: NonNullable<PickupPoint['schedule']>): ScheduleLine[] {
  const lines: ScheduleLine[] = [];
  DAYS.forEach((day, index) => {
    const raw = schedule[day]?.trim() ?? '';
    const hours = /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(raw) ? raw.replace('-', '–') : null;
    const last = lines.at(-1);
    if (last?.hours === hours && last.to === index - 1) {
      lines[lines.length - 1] = { ...last, to: index };
    } else {
      lines.push({ from: index, to: index, hours });
    }
  });
  return lines;
}

/** Short day names in a language, Monday first (2024-01-01 was a Monday). */
export function shortDayNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  return DAYS.map((_, index) => format.format(new Date(Date.UTC(2024, 0, 1 + index))));
}
