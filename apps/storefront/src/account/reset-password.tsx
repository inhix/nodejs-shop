'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState, useEffect, useRef, useState } from 'react';

import { Link } from '../i18n/navigation';
import { AuthField } from './auth-field';
import type { AuthFormState } from './form-actions';
import { fieldErrorKey, formErrorMessage } from './auth-messages';
import { takeTokenFromLocation } from './link-token';
import { confirmPasswordReset, requestPasswordReset } from './recovery-actions';

const INITIAL: AuthFormState = { at: 0 };

interface ResetPasswordProps {
  /** The contract's limits, passed in: `@shop/contracts` would bring Zod into the browser. */
  passwordLength: { min: number; max: number };
}

/**
 * `/reset-password` (#316, decision 5): the email form, or the new-password form when the page
 * was opened from the emailed link (`#token=…`, read and removed in the browser). The server and
 * a browser without scripts render the email form, which works without JavaScript.
 */
export function ResetPassword({ passwordLength }: ResetPasswordProps) {
  const t = useTranslations('Recovery');
  const [token, setToken] = useState<string | null>(null);
  // Reading the token also removes it from the address, so it must happen once: React runs
  // effects twice in development, and a second read would find no token and put the email
  // form back (#317: the reset link led back to the email form).
  const taken = useRef(false);
  useEffect(() => {
    if (taken.current) return;
    taken.current = true;
    // The fragment exists only in the browser, so the server renders the email form and this
    // reads the link's token after hydration.
    setToken(takeTokenFromLocation());
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <noscript>
        <p className="text-sm text-muted-foreground">{t('needsScript')}</p>
      </noscript>
      {token === null ? (
        <RequestResetForm />
      ) : (
        <NewPasswordForm token={token} passwordLength={passwordLength} />
      )}
    </div>
  );
}

function RequestResetForm() {
  const t = useTranslations('Recovery');
  const tAuth = useTranslations('Auth');
  const [state, action, pending] = useActionState(requestPasswordReset, INITIAL);
  const emailError = state.fieldErrors?.email;
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <p>{t('requestIntro')}</p>
      {state.done === true && (
        <Alert role="status">
          <AlertDescription>{t('sent')}</AlertDescription>
        </Alert>
      )}
      {state.formError !== undefined && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>
            <FormError state={state} />
          </AlertDescription>
        </Alert>
      )}
      <AuthField
        name="email"
        type="email"
        autoComplete="email"
        required
        label={tAuth('email')}
        defaultValue={state.values?.email}
        error={
          emailError === undefined
            ? undefined
            : tAuth(`fieldErrors.${fieldErrorKey('email', emailError)}`)
        }
      />
      <Button type="submit" disabled={pending} className="h-12 w-full text-[0.9375rem]">
        {pending ? t('sending') : t('send')}
      </Button>
      <Link href="/login" className="text-sm font-medium underline underline-offset-4">
        {t('backToSignIn')}
      </Link>
    </form>
  );
}

function NewPasswordForm({ token, passwordLength }: { token: string } & ResetPasswordProps) {
  const t = useTranslations('Recovery');
  const tAuth = useTranslations('Auth');
  const locale = useLocale();
  const [state, action, pending] = useActionState(confirmPasswordReset, INITIAL);
  const passwordError = state.fieldErrors?.newPassword;

  if (state.formError === 'invalid_password_reset_token') {
    return (
      <div className="flex flex-col gap-6">
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>{tAuth('formErrors.resetLinkInvalid')}</AlertDescription>
        </Alert>
        <RequestResetForm />
      </div>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="locale" value={locale} />
      <p>{t('newIntro')}</p>
      {state.formError !== undefined && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>
            <FormError state={state} />
          </AlertDescription>
        </Alert>
      )}
      <AuthField
        name="newPassword"
        type="password"
        autoComplete="new-password"
        attempt={state.at}
        required
        minLength={passwordLength.min}
        maxLength={passwordLength.max}
        label={t('newPassword')}
        hint={tAuth('passwordRules', passwordLength)}
        error={
          passwordError === undefined
            ? undefined
            : tAuth(`fieldErrors.${fieldErrorKey('newPassword', passwordError)}`)
        }
      />
      <Button type="submit" disabled={pending} className="h-12 w-full text-[0.9375rem]">
        {pending ? t('saving') : t('save')}
      </Button>
    </form>
  );
}

/** The form-level error, waits in minutes or hours (#321). */
function FormError({ state }: { state: AuthFormState }) {
  const tAuth = useTranslations('Auth');
  const message = formErrorMessage(state);
  return message === null ? null : tAuth(`formErrors.${message.key}`, message.values);
}
