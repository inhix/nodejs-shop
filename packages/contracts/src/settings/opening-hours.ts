import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';

/** Monday first, as a week is read in Ukraine. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** More than a shop plans ahead. */
export const MAX_DAYS_OFF = 50;

/** `HH:MM` in Kyiv. Written with two digits, so two times compare as text. */
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const workingTimeSchema = z
  .strictObject({ opens: timeSchema, closes: timeSchema })
  .refine(({ opens, closes }) => opens < closes, {
    path: ['closes'],
    error: 'The shop closes after it opens, on the same day.',
  })
  .meta({ id: 'WorkingTime' });

/** One day, or several in a row; both ends included. */
const daysOffSchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to, { path: ['to'], error: 'Ends before it starts.' })
  .meta({ id: 'DaysOff' });

/**
 * When staff answer (#820), in a form the code can calculate with; what the contacts page says
 * about it is a text of its own. `null`: a day the shop is closed.
 */
export const openingHoursSchema = z
  .strictObject({
    week: z.strictObject({
      mon: workingTimeSchema.nullable(),
      tue: workingTimeSchema.nullable(),
      wed: workingTimeSchema.nullable(),
      thu: workingTimeSchema.nullable(),
      fri: workingTimeSchema.nullable(),
      sat: workingTimeSchema.nullable(),
      sun: workingTimeSchema.nullable(),
    }),
    daysOff: z.array(daysOffSchema).max(MAX_DAYS_OFF),
  })
  .meta({ id: 'OpeningHours' });

/** `hours` is `null` until an administrator sets them. */
export const adminOpeningHoursSchema = z
  .object({ hours: openingHoursSchema.nullable(), version: versionSchema })
  .meta({ id: 'AdminOpeningHours' });

export const saveOpeningHoursRequestSchema = z
  .strictObject({ version: versionSchema, hours: openingHoursSchema })
  .meta({ id: 'SaveOpeningHoursRequest' });

export type WorkingTime = z.infer<typeof workingTimeSchema>;
export type DaysOff = z.infer<typeof daysOffSchema>;
export type OpeningHours = z.infer<typeof openingHoursSchema>;
export type AdminOpeningHours = z.infer<typeof adminOpeningHoursSchema>;
export type SaveOpeningHoursRequest = z.infer<typeof saveOpeningHoursRequestSchema>;
