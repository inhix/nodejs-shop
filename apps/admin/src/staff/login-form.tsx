'use client';

import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { signIn } from './sign-in-actions';
import type { SignInState } from './sign-in-state';

const INITIAL: SignInState = { at: 0 };

interface LoginFormProps {
  /** A checked `?next=` path, sent back with the form; `null` for the overview. */
  next: string | null;
}

/** Staff sign-in. A plain form posting to a server action: works without JavaScript too. */
export function LoginForm({ next }: LoginFormProps) {
  const t = useTranslations('Login');
  const [state, action, pending] = useActionState(signIn, INITIAL);
  const fieldError = (name: 'email' | 'password') => {
    const key = state.fieldErrors?.[name];
    return key === undefined ? undefined : t(`fieldErrors.${key}`);
  };
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {next !== null && <input type="hidden" name="next" value={next} />}
      {state.formError !== undefined && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>
            {t(`formErrors.${state.formError}`, { minutes: state.retryAfterMinutes ?? 1 })}
          </AlertDescription>
        </Alert>
      )}
      <FormField
        name="email"
        type="email"
        autoComplete="username"
        required
        label={t('email')}
        defaultValue={state.email}
        error={fieldError('email')}
      />
      <FormField
        name="password"
        type="password"
        autoComplete="current-password"
        required
        label={t('password')}
        error={fieldError('password')}
      />
      <Button type="submit" disabled={pending}>
        {pending ? t('submitting') : t('submit')}
      </Button>
    </form>
  );
}
