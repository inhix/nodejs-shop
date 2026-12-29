'use client';

import { INFO_LINE_MAX, LOCALES } from '@shop/contracts';
import type { AdminInfoLine } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { fieldIn } from '../staff/languages';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { saveInfoLine } from './info-line-actions';
import { INFO_LINE_FIELDS, infoLineValues } from './info-line-state';
import type { InfoLineState } from './info-line-state';

const send = keepingTyped<InfoLineState>(saveInfoLine, (form) => ({
  problem: 'unavailable',
  typed: { ...typedIn(form, INFO_LINE_FIELDS), shown: form.get('shown') === 'on' },
}));

/** The line above the shop's header (#735): its text in every language, a link, on or off. */
export function InfoLineForm({ line }: { line: AdminInfoLine }) {
  const t = useTranslations('InfoLine');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(line.version, state, pending);
  const form = useFirstInvalid(state, pending);
  const values = state.typed ?? infoLineValues(line);
  return (
    <section aria-labelledby="info-line" className="flex max-w-3xl flex-col gap-3">
      <h2 id="info-line" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('about')}</p>
      <form ref={form} action={run} className="flex flex-col gap-4" noValidate>
        <div aria-live="polite" className="empty:hidden">
          {state.saved === true && (
            <Alert role="note">
              <AlertDescription>{t(line.shown ? 'saved' : 'savedOff')}</AlertDescription>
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
        <label className="flex items-center gap-3 self-start py-1 text-sm">
          <input
            // As `SelectField`: React resets the form to what the box was first drawn with.
            key={String(values.shown)}
            type="checkbox"
            name="shown"
            defaultChecked={values.shown}
            className="size-5"
          />
          {t('shown')}
        </label>
        {/* Four short fields: seen together, without tabs. */}
        {INFO_LINE_FIELDS.map((name) => (
          <FormField
            key={name}
            name={name}
            label={t(`fields.${name}`)}
            defaultValue={values[name]}
            autoComplete="off"
            lang={LOCALES.find((language) => name === fieldIn(language, 'line'))}
            maxLength={name === 'link' ? 500 : INFO_LINE_MAX}
            error={state.errors?.includes(name) === true ? t(`errors.${name}`) : undefined}
            hint={
              name === 'lineUk'
                ? t('hint', { max: INFO_LINE_MAX })
                : name === 'link'
                  ? t('linkHint')
                  : undefined
            }
          />
        ))}
        <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
          {pending ? t('saving') : t('save')}
        </Button>
      </form>
    </section>
  );
}
