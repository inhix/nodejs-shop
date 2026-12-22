'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { Link } from '../i18n/navigation';
import { register, signIn } from './auth-actions';
import type { AuthFormState } from './auth-actions';
import { AuthField } from './auth-field';
import { fieldErrorKey, formErrorMessage } from './auth-messages';

const INITIAL: AuthFormState = { at: 0 };

interface AuthFormProps {
  /** A checked `?next=` path, sent back with the form; `null` for the default. */
  next: string | null;
}

/** Errors of one form, translated. */
function useErrors(state: AuthFormState) {
  const t = useTranslations('Auth');
  const field = (name: string) => {
    const code = state.fieldErrors?.[name];
    return code === undefined ? undefined : t(`fieldErrors.${fieldErrorKey(name, code)}`);
  };
  const message = formErrorMessage(state);
  const form = message === null ? undefined : t(`formErrors.${message.key}`, message.values);
  return { field, form };
}

/** Sign in (#314). A plain form posting to a server action: works without JavaScript too. */
export function SignInForm({ next }: AuthFormProps) {
  const t = useTranslations('Auth');
  const locale = useLocale();
  const [state, action, pending] = useActionState(signIn, INITIAL);
  const errors = useErrors(state);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="locale" value={locale} />
      {next !== null && <input type="hidden" name="next" value={next} />}
      {errors.form !== undefined && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>{errors.form}</AlertDescription>
        </Alert>
      )}
      <AuthField
        name="email"
        type="email"
        autoComplete="email"
        required
        label={t('email')}
        defaultValue={state.values?.email}
        error={errors.field('email')}
      />
      <AuthField
        name="password"
        type="password"
        autoComplete="current-password"
        attempt={state.at}
        required
        label={t('password')}
        error={errors.field('password')}
      />
      <Link
        href="/reset-password"
        className="-mt-2 self-start text-sm font-medium underline underline-offset-4"
      >
        {t('forgotPassword')}
      </Link>
      <Button type="submit" disabled={pending} className="h-12 w-full text-[0.9375rem]">
        {pending ? t('signingIn') : t('signIn')}
      </Button>
      <p className="text-sm">
        {t('noAccount')}{' '}
        <Link
          href={{ pathname: '/register', query: next === null ? {} : { next } }}
          className="font-medium underline underline-offset-4"
        >
          {t('register')}
        </Link>
      </p>
    </form>
  );
}

interface RegisterFormProps extends AuthFormProps {
  /**
   * The contract's password length limits, passed in by the page: importing `@shop/contracts`
   * here would bring Zod into the browser bundle.
   */
  passwordLength: { min: number; max: number };
}

/** Create an account (#314), in the page's language. Works without JavaScript too. */
export function RegisterForm({ next, passwordLength }: RegisterFormProps) {
  const t = useTranslations('Auth');
  const locale = useLocale();
  const [state, action, pending] = useActionState(register, INITIAL);
  const errors = useErrors(state);
  const emailTaken = state.fieldErrors?.email === 'email_taken';
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="locale" value={locale} />
      {next !== null && <input type="hidden" name="next" value={next} />}
      {errors.form !== undefined && (
        <Alert variant="destructive" aria-live="polite">
          <AlertDescription>{errors.form}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <AuthField
          name="firstName"
          autoComplete="given-name"
          required
          label={t('firstName')}
          defaultValue={state.values?.firstName}
          error={errors.field('firstName')}
        />
        <AuthField
          name="lastName"
          autoComplete="family-name"
          required
          label={t('lastName')}
          defaultValue={state.values?.lastName}
          error={errors.field('lastName')}
        />
      </div>
      <AuthField
        name="email"
        type="email"
        autoComplete="email"
        required
        label={t('email')}
        defaultValue={state.values?.email}
        error={errors.field('email')}
      />
      {emailTaken && (
        <p className="-mt-2 text-sm">
          <Link
            href={{ pathname: '/login', query: next === null ? {} : { next } }}
            className="font-medium underline underline-offset-4"
          >
            {t('signInInstead')}
          </Link>
        </p>
      )}
      <AuthField
        name="password"
        type="password"
        autoComplete="new-password"
        attempt={state.at}
        required
        minLength={passwordLength.min}
        maxLength={passwordLength.max}
        label={t('password')}
        hint={t('passwordRules', passwordLength)}
        error={errors.field('password')}
      />
      <Button type="submit" disabled={pending} className="h-12 w-full text-[0.9375rem]">
        {pending ? t('registering') : t('register')}
      </Button>
      {/* Links to the terms and privacy pages come with those pages (#307, 5i). */}
      <p className="text-sm text-muted-foreground">
        {t.rich('consent', {
          offer: (chunks) => (
            <Link href="/offer" className="underline underline-offset-4">
              {chunks}
            </Link>
          ),
          privacy: (chunks) => (
            <Link href="/privacy" className="underline underline-offset-4">
              {chunks}
            </Link>
          ),
        })}
      </p>
      <p className="text-sm">
        {t('haveAccount')}{' '}
        <Link
          href={{ pathname: '/login', query: next === null ? {} : { next } }}
          className="font-medium underline underline-offset-4"
        >
          {t('signIn')}
        </Link>
      </p>
    </form>
  );
}
