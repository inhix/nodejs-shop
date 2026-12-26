import { z } from 'zod';

/**
 * Whether Postgres can store the time, as UTC: it has no year 0000, and JavaScript writes a year
 * after 9999 in a form it does not read (#581).
 */
export function isStorableTime(time: string): boolean {
  const year = new Date(time).getUTCFullYear();
  return year >= 1 && year <= 9999;
}

/** A time with its offset that a client sends, to be stored or compared in a query. */
export const timeInputSchema = z.iso
  .datetime({ offset: true })
  .refine(isStorableTime, 'Must be in the years 1 to 9999.');
