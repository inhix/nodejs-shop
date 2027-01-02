'use server';

import { adminOpeningHoursSchema, saveOpeningHoursRequestSchema, WEEKDAYS } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { everyDay, openingHoursProblem, parseDaysOff, typedHours } from './opening-hours-state';
import type { OpeningHoursState } from './opening-hours-state';

/** Saves when staff answer customers (#820). */
export async function saveOpeningHours(
  _previous: OpeningHoursState,
  form: FormData,
): Promise<OpeningHoursState> {
  const typed = typedHours(form);
  const body = saveOpeningHoursRequestSchema.safeParse({
    version: Number(form.get('version')),
    hours: {
      week: everyDay((day) => {
        const { open, opens, closes } = typed.week[day];
        return open ? { opens, closes } : null;
      }),
      daysOff: parseDaysOff(typed.daysOff),
    },
  });
  if (!body.success) {
    const refused = body.error.issues.map(({ path }) => {
      const day = WEEKDAYS.find((weekday) => path.includes(weekday));
      return day ?? 'daysOff';
    });
    return { errors: [...new Set(refused)], typed };
  }
  const client = await getApiClient();
  const saved = await load(adminOpeningHoursSchema, () =>
    client.PUT('/admin/opening-hours', { body: body.data }),
  );
  refresh();
  if (saved.ok) return { saved: true };
  return { problem: openingHoursProblem(saved.error.code), typed };
}
