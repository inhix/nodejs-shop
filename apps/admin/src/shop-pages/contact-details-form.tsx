'use client';

import { LOCALES } from '@shop/contracts';
import type { AdminContactDetails } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { fieldIn } from '../staff/languages';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { saveContactDetails } from './contact-details-actions';
import { CONTACT_FIELDS, contactValues } from './contact-details-state';
import type { ContactDetailsState } from './contact-details-state';

const send = keepingTyped<ContactDetailsState>(saveContactDetails, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, CONTACT_FIELDS),
}));

/** The shop's phone, email and opening hours, which every page names the same (#734). */
export function ContactDetailsForm({ details }: { details: AdminContactDetails }) {
  const t = useTranslations('Pages');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(details.version, state, pending);
  const form = useFirstInvalid(state, pending);
  const values = state.typed ?? contactValues(details);
  return (
    <section aria-labelledby="contact-details" className="flex max-w-xl flex-col gap-4">
      <h2 id="contact-details" className="text-lg font-semibold">
        {t('details.title')}
      </h2>
      <p className="text-sm text-muted-foreground">{t('details.about')}</p>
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
        {/* Three short lines: seen together, without tabs. */}
        {CONTACT_FIELDS.map((name) => (
          <FormField
            key={name}
            name={name}
            label={t(`details.${name}`)}
            defaultValue={values[name]}
            autoComplete="off"
            lang={LOCALES.find((language) => name === fieldIn(language, 'hours'))}
            error={state.errors?.includes(name) === true ? t(`details.errors.${name}`) : undefined}
            hint={name === 'hoursUk' ? t('details.hoursHint') : undefined}
          />
        ))}
        <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
          {pending ? t('saving') : t('details.save')}
        </Button>
      </form>
    </section>
  );
}
