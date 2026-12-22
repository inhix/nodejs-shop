'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { formErrorMessage } from './auth-messages';
import type { AuthFormState } from './form-actions';
import { resendVerification } from './recovery-actions';

const INITIAL: AuthFormState = { at: 0 };

/**
 * On `/account` while the email is not confirmed (#316, decision 4), with a button that emails a
 * new link. A plain form posting to a server action: works without JavaScript too.
 */
export function VerificationNotice({ email }: { email: string }) {
  const t = useTranslations('Account');
  const tAuth = useTranslations('Auth');
  const [state, action, pending] = useActionState(resendVerification, INITIAL);
  const message = formErrorMessage(state);
  return (
    <Alert>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{t('verifyNotice', { email })}</p>
        <form action={action}>
          <Button type="submit" variant="outline" className="h-10 px-4" disabled={pending}>
            {pending ? t('resending') : t('resend')}
          </Button>
        </form>
        <p role="status" className="text-sm">
          {state.done === true && t('resent')}
          {state.formError !== undefined && (
            <span className="text-destructive">
              {message !== null && tAuth(`formErrors.${message.key}`, message.values)}
            </span>
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}
