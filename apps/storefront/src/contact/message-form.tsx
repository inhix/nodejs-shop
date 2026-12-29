'use client';

import { MAX_SUPPORT_MESSAGE_LENGTH } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { AuthField } from '../account/auth-field';
import { fieldErrorKey, formErrorMessage } from '../account/auth-messages';
import { keepingTyped } from '../account/keeping-typed';
import { LongTextField } from '../account/long-text-field';
import type { AuthFormState } from '../account/form-actions';
import { Link } from '../i18n/navigation';
import { MESSAGE_FIELDS, TRAP_FIELD } from './message-fields';
import type { MessageField } from './message-fields';
import { sendMessage } from './send-message';

const INITIAL: AuthFormState = { at: 0 };
const send = keepingTyped(sendMessage, MESSAGE_FIELDS);

/** On the contacts page (#695): a message to the shop, answered by email. */
export function MessageForm() {
  const t = useTranslations('Contact');
  const tAuth = useTranslations('Auth');
  const locale = useLocale();
  const [state, action, pending] = useActionState(send, INITIAL);
  const formError = formErrorMessage(state);
  const field = (name: MessageField) => {
    const code = state.fieldErrors?.[name];
    return {
      name,
      defaultValue: state.values?.[name] ?? '',
      error: code === undefined ? undefined : tAuth(`fieldErrors.${fieldErrorKey(name, code)}`),
    };
  };
  return (
    <section aria-labelledby="leave-message" className="flex max-w-xl flex-col gap-4">
      <h2 id="leave-message" className="text-xl font-semibold">
        {t('formTitle')}
      </h2>
      {state.done === true ? (
        // The button that had the focus is gone: moving it here also has it read out.
        <Alert ref={(alert) => alert?.focus()} tabIndex={-1} role="status">
          <AlertDescription>{t('sent')}</AlertDescription>
        </Alert>
      ) : (
        <form action={action} className="flex flex-col gap-4" noValidate>
          {formError !== null && (
            <Alert variant="destructive" aria-live="polite">
              <AlertDescription>
                {tAuth(`formErrors.${formError.key}`, formError.values)}
              </AlertDescription>
            </Alert>
          )}
          <input type="hidden" name="locale" value={locale} />
          <div aria-hidden="true" className="sr-only">
            <input type="text" name={TRAP_FIELD} tabIndex={-1} autoComplete="off" />
          </div>
          <AuthField {...field('name')} label={t('name')} autoComplete="name" required />
          <AuthField
            {...field('email')}
            type="email"
            label={t('email')}
            hint={t('emailHint')}
            autoComplete="email"
            required
          />
          <AuthField
            {...field('orderNumber')}
            label={t('orderNumber')}
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
          />
          <LongTextField
            {...field('message')}
            label={t('message')}
            rows={6}
            required
            maxLength={MAX_SUPPORT_MESSAGE_LENGTH}
          />
          <Button type="submit" className="h-12 self-start px-6" disabled={pending}>
            {pending ? t('sending') : t('send')}
          </Button>
          <p className="text-sm text-muted-foreground">
            {t.rich('privacy', {
              link: (chunks) => (
                <Link href="/privacy" className="underline underline-offset-4">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </form>
      )}
    </section>
  );
}
