'use client';

import type { Locale, Money } from '@shop/contracts';
import { Button, formatMoney } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useEffect } from 'react';

import { Link } from '../i18n/navigation';
import { announceCartChange } from '../site/cookie-hints';
import { addSample } from './cart-actions';
import type { CartActionState } from './cart-actions';
import { sampleErrorKey } from './cart-error';

const IDLE: CartActionState = { result: 'idle' };

/**
 * "Замовити зразок 10×10 см" under add-to-cart (#388): one sample of the selected colour, at the
 * price the API gave. A plain form posting to a server action, so it works before scripts load.
 * It says what delivery costs, since that can be more than the sample, and that a good sample
 * cannot be returned (#432 Q6).
 */
export function AddSample({
  variantId,
  price,
  locale,
}: {
  variantId: string;
  price: Money;
  locale: Locale;
}) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(addSample, IDLE);
  const doneAt = state.result === 'done' ? state.at : null;
  useEffect(() => {
    if (doneAt !== null) announceCartChange();
  }, [doneAt]);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="variantId" value={variantId} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        aria-describedby="add-sample-note add-sample-status"
        className="h-12 w-full text-[0.9375rem]"
      >
        {pending
          ? t('Product.adding')
          : t('Product.sample.order', { price: formatMoney(price, locale) })}
      </Button>
      <p id="add-sample-note" className="text-sm text-muted-foreground">
        {t('Product.sample.delivery')} {t('Product.sample.returns')}
      </p>
      <p id="add-sample-status" role="status" className="text-sm">
        {state.result === 'done' && (
          <>
            {t('Product.sample.added')}{' '}
            <Link href="/cart" className="font-medium underline underline-offset-4">
              {t('Product.goToCart')}
            </Link>
          </>
        )}
        {state.result === 'error' && (
          <span className="text-destructive">{t(`Cart.errors.${sampleErrorKey(state)}`)}</span>
        )}
      </p>
    </form>
  );
}
