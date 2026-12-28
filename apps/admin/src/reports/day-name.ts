import type { Locale } from 'next-intl';

/** `2026-12-24` as "24 груд.": already a Kyiv day, so no time zone may move it. */
export function dayName(day: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}
