'use client';

import { WEEKDAYS } from '@shop/contracts';
import type { AdminOpeningHours, Weekday } from '@shop/contracts';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { Alert, AlertDescription, Button, Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { TextAreaField } from '../staff/text-area-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { saveOpeningHours } from './opening-hours-actions';
import { openingHoursValues, typedHours } from './opening-hours-state';
import type { DayValues, OpeningHoursState } from './opening-hours-state';

const send = keepingTyped<OpeningHoursState>(saveOpeningHours, (form) => ({
  problem: 'unavailable',
  typed: typedHours(form),
}));

/** When staff answer customers (#820): each weekday's time, and days off. */
export function OpeningHoursForm({ hours }: { hours: AdminOpeningHours }) {
  const t = useTranslations('OpeningHours');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(hours.version, state, pending);
  const form = useFirstInvalid(state, pending);
  const values = state.typed ?? openingHoursValues(hours);
  return (
    <section aria-labelledby="opening-hours" className="flex max-w-3xl flex-col gap-3">
      <h2 id="opening-hours" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('about')}</p>
      {hours.hours === null && <p className="text-sm">{t('notSet')}</p>}
      <form ref={form} action={run} className="flex flex-col gap-4" noValidate>
        <div aria-live="polite" className="empty:hidden">
          {state.saved === true && (
            <Alert role="note">
              <AlertDescription>{t('saved')}</AlertDescription>
            </Alert>
          )}
          {(state.errors !== undefined || state.problem !== undefined) && (
            <Alert role="note" variant="destructive">
              <AlertDescription>
                {state.problem === undefined ? t('invalid') : t(`problems.${state.problem}`)}
              </AlertDescription>
            </Alert>
          )}
        </div>
        <input type="hidden" name="version" value={version} />
        <ul className="flex flex-col divide-y border-y">
          {WEEKDAYS.map((day) => (
            <DayRow
              key={day}
              day={day}
              values={values.week[day]}
              wrong={state.errors?.includes(day) === true}
            />
          ))}
        </ul>
        <TextAreaField
          name="daysOff"
          label={t('daysOff')}
          hint={t('daysOffHint')}
          defaultValue={values.daysOff}
          error={state.errors?.includes('daysOff') === true ? t('daysOffError') : undefined}
        />
        <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
          {pending ? t('saving') : t('save')}
        </Button>
      </form>
    </section>
  );
}

function DayRow({ day, values, wrong }: { day: Weekday; values: DayValues; wrong: boolean }) {
  const t = useTranslations('OpeningHours');
  const name = t(`days.${day}`);
  const error = `opening-${day}-error`;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 text-sm">
      <label className="flex w-36 items-center gap-3 py-1">
        <input
          // As `SelectField`: React resets the form to what the box was first drawn with.
          key={String(values.open)}
          type="checkbox"
          name={`${day}Open`}
          defaultChecked={values.open}
          className="size-5"
        />
        {name}
      </label>
      <span className="flex items-center gap-2">
        {(['opens', 'closes'] as const).map((edge) => (
          <span key={edge} className="flex items-center gap-2">
            {edge === 'closes' && <span aria-hidden="true">–</span>}
            <Input
              type="time"
              name={`${day}${edge === 'opens' ? 'Opens' : 'Closes'}`}
              aria-label={t(edge, { day: name })}
              defaultValue={values[edge]}
              aria-invalid={wrong ? true : undefined}
              aria-describedby={wrong ? error : undefined}
              className="w-28 tabular-nums"
            />
          </span>
        ))}
      </span>
      {wrong && (
        <p id={error} className="w-full text-destructive">
          {t('timeError')}
        </p>
      )}
    </li>
  );
}
