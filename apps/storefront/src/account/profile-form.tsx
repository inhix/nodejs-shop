'use client';

import type { User } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { updateProfile } from './account-actions';
import { AuthField } from './auth-field';
import { fieldErrorKey, formErrorMessage } from './auth-messages';
import type { AuthFormState, ProfileField } from './form-actions';

const INITIAL: AuthFormState = { at: 0 };

/**
 * The customer's own details (#400). After saving, the fields show what the API stored (the
 * phone as +380…); after a refusal, what was typed. The email cannot be changed here.
 */
export function ProfileForm({
  user,
}: {
  user: Pick<User, 'firstName' | 'lastName' | 'paternalName' | 'phone' | 'email'>;
}) {
  const t = useTranslations('Account');
  const tAuth = useTranslations('Auth');
  const [state, action, pending] = useActionState(updateProfile, INITIAL);
  const formError = formErrorMessage(state);
  const field = (name: ProfileField) => {
    const code = state.fieldErrors?.[name];
    return {
      name,
      defaultValue: state.values?.[name] ?? user[name] ?? '',
      error: code === undefined ? undefined : tAuth(`fieldErrors.${fieldErrorKey(name, code)}`),
    };
  };
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state.done === true && (
        <Alert role="status">
          <AlertDescription>{t('profileSaved')}</AlertDescription>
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
        {...field('lastName')}
        autoComplete="family-name"
        required
        label={t('lastName')}
        hint={t('nameHint')}
      />
      <AuthField
        {...field('firstName')}
        autoComplete="given-name"
        required
        label={t('firstName')}
      />
      <AuthField
        {...field('paternalName')}
        autoComplete="additional-name"
        label={t('paternalName')}
      />
      <AuthField
        {...field('phone')}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        label={t('phone')}
        placeholder="+380 67 123 45 67"
      />
      <div className="flex flex-col gap-1.5 text-sm">
        <p className="font-medium">{t('email')}</p>
        <p className="text-base break-words">{user.email}</p>
        <p className="text-muted-foreground">{t('emailFixed')}</p>
      </div>
      <Button type="submit" className="h-12 self-start px-6" disabled={pending}>
        {pending ? t('savingProfile') : t('saveProfile')}
      </Button>
    </form>
  );
}
