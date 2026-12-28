'use client';

import { lineTotal } from '@shop/contracts';
import type { Locale, Money } from '@shop/contracts';
import { Button, cn, formatLength, formatMoney, perMetre } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useId, useRef, useState } from 'react';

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
  /** A piece's price, for the phone's bar (#383). */
  price: Money;
  /** The product and the chosen values, for the phone's bar: "Кеди · 41". */
  summary: string;
}

const IDLE: CartActionState = { result: 'idle' };

/** Below this width the bar shows once the main button has scrolled away (#383). */
const PHONE_QUERY = '(max-width: 767px)';

/**
 * Adds one of the selected variant (#312, decisions 3 and 4), or the picked length of a fabric
 * (#374) with the line's total above the button (#383), and says so on the page. A plain form
 * posting to a server action, so it works before the page's scripts load, too. Disabled for a
 * length that does not fit; the API refuses it anyway, and a variant that sold out meanwhile. A
 * sold-out variant has no button, only what this form last said: the page may learn that the last
 * piece is gone just after it was added.
 *
 * On a phone, once the button has scrolled out of view, a bar at the bottom repeats it with the
 * length and the total (#383, decision 4). Its button submits this same form (`form=`), so it
 * adds exactly what the page shows.
 */
export function AddToCart({ variantId, inStock, locale, length, price, summary }: AddToCartProps) {
  const t = useTranslations();
  const formId = useId();
  const [state, action, pending] = useActionState(addToCart, IDLE);
  const [steps, setSteps] = useState<number | null>(length?.rule.minQuantity ?? null);
  const button = useRef<HTMLButtonElement>(null);
  const [barShown, setBarShown] = useState(false);
  const doneAt = state.result === 'done' ? state.at : null;
  useEffect(() => {
    if (doneAt !== null) announceCartChange();
  }, [doneAt]);

  // The bar shows while the main button is above the screen: scrolled past, not yet reached.
  // Measured on scroll and resize, so a jump past the button (a fling, a link) counts too.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = button.current;
        if (element !== null) setBarShown(element.getBoundingClientRect().bottom < 0);
      });
    };
    measure();
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);

  // While the bar shows on a phone, the page ends above it, so it never covers the footer.
  useEffect(() => {
    if (!barShown || !window.matchMedia(PHONE_QUERY).matches) return;
    document.body.style.paddingBottom = '5rem';
    return () => {
      document.body.style.paddingBottom = '';
    };
  }, [barShown]);

  const lengthFits = length === null || steps !== null;
  const disabled = pending || !lengthFits;
  const total =
    length === null ? price : steps === null ? null : lineTotal(length.unitPrice, steps);
  const label = pending ? t('Product.adding') : t('Product.addToCart');

  return (
    <form
      id={formId}
      action={action}
      className={cn('flex flex-col gap-3', !inStock && state.result === 'idle' && 'hidden')}
    >
      <input type="hidden" name="variantId" value={variantId} />
      {length !== null && inStock && (
        <>
          <LengthPicker rule={length.rule} locale={locale} onLengthChange={setSteps} />
          {/* E1: "1,3 м × 315,00 ₴/м" and the total (#383); announced as the length changes. */}
          <p
            aria-live="polite"
            className="mt-1 flex items-baseline justify-between gap-3 border-t pt-3 tabular-nums"
          >
            {steps !== null && total !== null && (
              <>
                <span className="text-sm text-muted-foreground">
                  {t('Product.length.totalOf', {
                    length: formatLength(steps, locale),
                    price: `${formatMoney(length.pricePerMetre, locale)}${perMetre(locale)}`,
                  })}
                </span>
                <strong className="text-xl">{formatMoney(total, locale)}</strong>
              </>
            )}
          </p>
        </>
      )}
      {inStock && (
        <Button
          ref={button}
          type="submit"
          disabled={disabled}
          aria-describedby="add-to-cart-status"
          className="h-12 w-full text-[0.9375rem]"
        >
          {label}
        </Button>
      )}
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
          <AddToCartError code={state.code} length={length} locale={locale} />
        )}
      </p>
      {inStock && (
        <div
          role="region"
          aria-label={t('Product.buyBar')}
          hidden={!barShown}
          className={cn(
            'fixed inset-x-0 bottom-0 z-40 flex items-center gap-3 border-t border-foreground bg-background px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-6px_18px_rgb(31_27_22/0.08)] md:hidden',
          )}
        >
          <div className="flex min-w-0 flex-col leading-tight">
            <span className="truncate text-[0.8125rem] text-muted-foreground">
              {length !== null && steps !== null
                ? `${summary} · ${formatLength(steps, locale)}`
                : summary}
            </span>
            {total !== null && (
              <strong className="text-lg tabular-nums">{formatMoney(total, locale)}</strong>
            )}
          </div>
          <Button type="submit" form={formId} disabled={disabled} className="ml-auto h-12 px-5">
            {label}
          </Button>
        </div>
      )}
    </form>
  );
}

/**
 * Why nothing was added. For a length that does not fit, the fabric's own minimum and step (#430
 * P12), said of the length in the cart: the API checks the new length plus what is there already.
 */
export function AddToCartError({
  code,
  length,
  locale,
}: {
  code: string;
  length: FabricLength | null;
  locale: Locale;
}) {
  const t = useTranslations();
  const key = cartErrorKey({ code });
  return (
    <span className="text-destructive">
      {key === 'invalidLength' && length !== null
        ? t('Product.length.refused', {
            min: formatLength(length.rule.minQuantity, locale),
            step: String(length.rule.quantityStep * 10),
          })
        : t(`Cart.errors.${key}`)}
    </span>
  );
}
