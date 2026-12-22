'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { changePassword } from './account-actions';
import { AuthField } from './auth-field';
import { fieldErrorKey, formErrorMessage } from './auth-messages';
import type { AuthFormState } from './form-actions';

const INITIAL: AuthFormState = { at: 0 };

/**
 * The password change form (#336): the current password and a new one, both with the
 * show-password toggle. After a change the form is empty again and says that every other
 * device was signed out.
 */
export function ChangePasswordForm({
  passwordLength,
}: {
  passwordLength: { min: number; max: number };
}) {
  const t = useTranslations('Account');
  const tAuth = useTranslations('Auth');
  const [state, action, pending] = useActionState(changePassword, INITIAL);
  const formError = formErrorMessage(state);
  const fieldError = (field: string) => {
    const code = state.fieldErrors?.[field];
    return code === undefined ? undefined : tAuth(`fieldErrors.${fieldErrorKey(field, code)}`);
  };
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state.done === true && (
        <Alert role="status">
          <AlertDescription>{t('passwordChanged')}</AlertDescription>
        </Alert>
      )}
      {formError !== null && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>
            {tAuth(`formErrors.${formError.key}`, formError.values)}
          </AlertDescription>
        </Alert>
      )}
      <AuthField
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        attempt={state.at}
        required
        label={t('currentPassword')}
        error={fieldError('currentPassword')}
      />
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
        error={fieldError('newPassword')}
      />
      <Button type="submit" className="h-12 self-start px-6" disabled={pending}>
        {pending ? t('changingPassword') : t('changePassword')}
      </Button>
    </form>
  );
}
