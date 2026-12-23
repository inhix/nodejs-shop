'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import type { Locale } from '@shop/contracts';
import { useActionState, useEffect, useState } from 'react';

import { Link } from '../i18n/navigation';
import { LengthPicker } from '../product/length-picker';
import type { FabricLength } from '../product/length-picker';
import { addToCart } from './cart-actions';
import type { CartActionState } from './cart-actions';
import { announceCartChange } from '../site/cookie-hints';
import { cartErrorKey } from './cart-error';

interface AddToCartProps {
  variantId: string;
  inStock: boolean;
  locale: Locale;
  /** For fabric: the length to add, picked here (#374). Pieces add one. */
  length: FabricLength | null;
}

const IDLE: CartActionState = { result: 'idle' };

/**
 * Adds one of the selected variant (#312, decisions 3 and 4), or the picked length of a fabric
 * (#374), and says so on the page. A plain form posting to a server action, so it works before
 * the page's scripts load, too. Disabled for a variant out of stock, or a length that does not
 * fit; the API refuses either anyway if this page is stale.
 */
export function AddToCart({ variantId, inStock, locale, length }: AddToCartProps) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(addToCart, IDLE);
  const [lengthFits, setLengthFits] = useState(true);
  const doneAt = state.result === 'done' ? state.at : null;
  useEffect(() => {
    if (doneAt !== null) announceCartChange();
  }, [doneAt]);

  return (
    <form action={action} className="flex flex-col items-start gap-2 max-md:items-stretch">
      <input type="hidden" name="variantId" value={variantId} />
      {length !== null && inStock && (
        <div className="mb-3">
          <LengthPicker {...length} locale={locale} onFitsChange={setLengthFits} />
        </div>
      )}
      <Button
        type="submit"
        disabled={!inStock || pending || !lengthFits}
        aria-describedby="add-to-cart-status"
        className="h-12 px-8 text-[0.9375rem]"
      >
        {pending ? t('Product.adding') : t('Product.addToCart')}
      </Button>
      <p id="add-to-cart-status" role="status" className="text-sm">
        {state.result === 'done' && (
          <>
            {t('Product.added')}{' '}
            <Link href="/cart" className="font-medium underline underline-offset-4">
              {t('Product.goToCart')}
            </Link>
          </>
        )}
        {state.result === 'error' && (
          <span className="text-destructive">{t(`Cart.errors.${cartErrorKey(state)}`)}</span>
        )}
      </p>
    </form>
  );
}
