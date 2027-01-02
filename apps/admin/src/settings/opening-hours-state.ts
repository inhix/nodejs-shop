import { WEEKDAYS } from '@shop/contracts';
import type { AdminOpeningHours, DaysOff, Weekday } from '@shop/contracts';

const PROBLEMS = ['stale_version', 'forbidden', 'unavailable'] as const;
export type OpeningHoursProblem = (typeof PROBLEMS)[number] | 'generic';

/** A day as the form shows it; a closed one keeps its times. */
export interface DayValues {
  readonly open: boolean;
  readonly opens: string;
  readonly closes: string;
}

export interface OpeningHoursValues {
  readonly week: Readonly<Record<Weekday, DayValues>>;
  /** One line per day off, or per several in a row. */
  readonly daysOff: string;
}

/** What the last try to save came to. */
export interface OpeningHoursState {
  readonly saved?: boolean;
  readonly problem?: OpeningHoursProblem;
  /** The days whose times are wrong, and `daysOff`. */
  readonly errors?: readonly (Weekday | 'daysOff')[];
  readonly typed?: OpeningHoursValues;
}

/** What a day starts with until somebody sets it. */
const USUAL = { opens: '09:00', closes: '18:00' } as const;
const WEEKEND: readonly Weekday[] = ['sat', 'sun'];

export function everyDay<T>(make: (day: Weekday) => T): Record<Weekday, T> {
  return Object.fromEntries(WEEKDAYS.map((day) => [day, make(day)])) as Record<Weekday, T>;
}

export function openingHoursValues({ hours }: AdminOpeningHours): OpeningHoursValues {
  return {
    week: everyDay((day) => {
      if (hours === null) return { ...USUAL, open: !WEEKEND.includes(day) };
      return { ...(hours.week[day] ?? USUAL), open: hours.week[day] !== null };
    }),
    daysOff: (hours?.daysOff ?? [])
      .map(({ from, to }) => (from === to ? written(from) : `${written(from)} – ${written(to)}`))
      .join('\n'),
  };
}

export function typedHours(form: FormData): OpeningHoursValues {
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  return {
    week: everyDay((day) => ({
      open: form.get(`${day}Open`) === 'on',
      opens: text(`${day}Opens`),
      closes: text(`${day}Closes`),
    })),
    daysOff: text('daysOff').replaceAll('\r\n', '\n').slice(0, 5_000),
  };
}

/** `24.08.2027` or `24.08.2027 – 31.08.2027` on each line; a line that is neither stays as typed. */
export function parseDaysOff(typed: string): DaysOff[] {
  return typed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const [from = '', to = from, ...rest] = line.split(/\s*[-–—]\s*/);
      return rest.length > 0 ? { from: line, to: line } : { from: isoDay(from), to: isoDay(to) };
    });
}

function isoDay(typed: string): string {
  const [, day = '', month = '', year = ''] = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(typed) ?? [];
  return year === '' ? typed : `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function written(day: string): string {
  return day.split('-').toReversed().join('.');
}

export function openingHoursProblem(code: string | undefined): OpeningHoursProblem {
  return PROBLEMS.find((problem) => problem === code) ?? 'generic';
}
