'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { enterStaffCode } from './account-actions';
import { AuthField } from './auth-field';
import { fieldErrorKey, formErrorMessage } from './auth-messages';
import type { AuthFormState } from './form-actions';

const INITIAL: AuthFormState = { at: 0 };

/** Staff enter their second factor's code here before the page's own form (#593, ADR 0037). */
export function StaffCodeForm() {
  const t = useTranslations('Account');
  const tAuth = useTranslations('Auth');
  const [state, action, pending] = useActionState(enterStaffCode, INITIAL);
  const formError = formErrorMessage(state);
  const code = state.fieldErrors?.code;
  return (
    <form action={action} className="flex max-w-md flex-col gap-4" noValidate>
      <p>{t('staffCodeIntro')}</p>
      {formError !== null && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>
            {tAuth(`formErrors.${formError.key}`, formError.values)}
          </AlertDescription>
        </Alert>
      )}
      <AuthField
        name="code"
        type="text"
        autoComplete="one-time-code"
        spellCheck={false}
        maxLength={40}
        required
        label={t('staffCode')}
        hint={t('staffCodeHint')}
        error={code === undefined ? undefined : tAuth(`fieldErrors.${fieldErrorKey('code', code)}`)}
      />
      <Button type="submit" className="h-12 self-start px-6" disabled={pending}>
        {pending ? t('checkingStaffCode') : t('confirmStaffCode')}
      </Button>
    </form>
  );
}
