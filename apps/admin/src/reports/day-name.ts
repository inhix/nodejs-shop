const DAY = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** `2026-12-24` as "24 груд.": already a Kyiv day, so no time zone may move it. */
export function dayName(day: string): string {
  return DAY.format(new Date(`${day}T00:00:00Z`));
}
