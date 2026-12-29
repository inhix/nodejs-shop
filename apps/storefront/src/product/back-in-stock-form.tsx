'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState, useEffect, useState } from 'react';

import { AuthField } from '../account/auth-field';
import { fieldErrorKey, formErrorMessage } from '../account/auth-messages';
import type { AuthFormState } from '../account/form-actions';
import { keepingTyped } from '../account/keeping-typed';
import { Link } from '../i18n/navigation';
import { readSignedIn } from '../site/cookie-hints';
import { askForBackInStock, myEmail } from './back-in-stock-actions';

const INITIAL: AuthFormState = { at: 0 };
const send = keepingTyped(askForBackInStock, ['email']);

/**
 * "Повідомити, коли з'явиться" for a sold-out variant (#751), in place of the add-to-cart button.
 * A plain form posting to a server action, so it works before the page's scripts load.
 */
export function BackInStockForm({ variantId }: { variantId: string }) {
  const t = useTranslations('Product.backInStock');
  const tAuth = useTranslations('Auth');
  const locale = useLocale();
  const [state, action, pending] = useActionState(send, INITIAL);
  // `null` until somebody types: then a customer's own address may still arrive.
  const [typed, setTyped] = useState<string | null>(state.values?.email ?? null);
  const [own, setOwn] = useState('');
  useEffect(() => {
    if (!readSignedIn()) return;
    let shown = true;
    myEmail().then(
      (email) => {
        if (shown && email !== null) setOwn(email);
      },
      // The field stays empty, as for a guest.
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, []);

  if (state.done === true) {
    return (
      // The button that had the focus is gone: moving it here also has it read out.
      <Alert ref={(alert) => alert?.focus()} tabIndex={-1} role="status">
        <AlertDescription>{t('done', { email: state.values?.email ?? '' })}</AlertDescription>
      </Alert>
    );
  }
  const code = state.fieldErrors?.email;
  const formError = formErrorMessage(state);
  return (
    <form action={action} noValidate aria-labelledby="back-in-stock" className="border p-4">
      <h2 id="back-in-stock" className="font-semibold">
        {t('title')}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('about')}</p>
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="locale" value={locale} />
      <div className="mt-4 flex flex-col gap-3">
        {formError !== null && (
          <Alert variant="destructive" aria-live="polite">
            <AlertDescription>
              {state.formError === 'in_stock'
                ? t('inStock')
                : tAuth(`formErrors.${formError.key}`, formError.values)}
            </AlertDescription>
          </Alert>
        )}
        <AuthField
          name="email"
          type="email"
          label={t('email')}
          autoComplete="email"
          required
          maxLength={254}
          value={typed ?? own}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
          error={
            code === undefined ? undefined : tAuth(`fieldErrors.${fieldErrorKey('email', code)}`)
          }
        />
        <Button type="submit" className="h-12 w-full text-[0.9375rem]" disabled={pending}>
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
      </div>
    </form>
  );
}
