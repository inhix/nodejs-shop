import type { Cart } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, formatMoney } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';

import { ProductImage } from '../images/product-image';
import { Link } from '../i18n/navigation';
import { CartLineControls } from './cart-line-controls';
import { lineRules } from './cart-line-rules';

interface CartViewProps {
  cart: Cart;
  locale: Locale;
}

/** A line's picture is drawn 80 px wide. */
const LINE_IMAGE_SIZES = '80px';

/**
 * The cart as the API returned it: prices, line totals and the subtotal are the API's, never
 * computed here (CLAUDE.md). Lines that cannot be ordered say why and stay until the customer
 * changes them (#312, decision 6).
 */
export function CartView({ cart, locale }: CartViewProps) {
  const t = useTranslations('Cart');
  if (cart.lines.length === 0) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p>{t('empty')}</p>
        <Link href="/catalog" className={buttonVariants()}>
          {t('browse')}
        </Link>
      </div>
    );
  }
  const orderable = cart.lines.every((line) => line.status === 'ok');
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
      <ul className="flex flex-col divide-y" aria-label={t('lines')}>
        {cart.lines.map((line) => {
          const rules = lineRules(line);
          const attributes = Object.values(line.attributes);
          return (
            <li key={line.variantId} className="flex gap-4 py-4">
              <div className="relative aspect-[4/5] w-20 shrink-0 overflow-hidden rounded-md bg-muted">
                {line.image === null ? (
                  <ImageIcon
                    aria-hidden="true"
                    className="absolute inset-0 m-auto size-6 text-muted-foreground"
                  />
                ) : (
                  <ProductImage src={line.image.url} alt="" sizes={LINE_IMAGE_SIZES} />
                )}
              </div>
              <div className="flex flex-1 flex-col gap-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <div>
                    <Link
                      href={{
                        pathname: `/product/${line.productSlug}`,
                        query: { variant: line.variantId },
                      }}
                      className="font-medium hover:underline"
                    >
                      {line.name}
                    </Link>
                    {attributes.length > 0 && (
                      <p className="text-sm text-muted-foreground">{attributes.join(' / ')}</p>
                    )}
                    <p className="text-sm text-muted-foreground">
                      {t('unitPrice', { price: formatMoney(line.unitPrice, locale) })}
                    </p>
                  </div>
                  <p className="font-semibold tabular-nums">
                    {rules.removeOnly ? '—' : formatMoney(line.lineTotal, locale)}
                  </p>
                </div>
                {rules.notice !== null && (
                  <p className="text-sm font-medium text-destructive">
                    {t(`lineNotices.${rules.notice}`)}
                  </p>
                )}
                <CartLineControls
                  variantId={line.variantId}
                  name={line.name}
                  quantity={line.quantity}
                  rules={rules}
                />
              </div>
            </li>
          );
        })}
      </ul>
      <section
        aria-labelledby="cart-summary"
        className="flex flex-col gap-4 self-start rounded-lg border p-4"
      >
        <h2 id="cart-summary" className="text-lg font-semibold">
          {t('summary')}
        </h2>
        <div className="flex justify-between gap-4">
          <span>{t('subtotal')}</span>
          <span className="font-semibold tabular-nums">{formatMoney(cart.subtotal, locale)}</span>
        </div>
        <p className="text-sm text-muted-foreground">{t('delivery')}</p>
        {/* Checkout only when every line can be ordered as it is (#326, decision 6). */}
        {orderable ? (
          <Link href="/checkout" className={buttonVariants()}>
            {t('checkout')}
          </Link>
        ) : (
          <>
            <Button disabled aria-describedby="checkout-note">
              {t('checkout')}
            </Button>
            <p id="checkout-note" className="text-sm text-muted-foreground">
              {t('fixLinesFirst')}
            </p>
          </>
        )}
      </section>
    </div>
  );
}

/** The cart could not be loaded. */
export function CartUnavailable({ messageKey }: { messageKey: 'unavailable' | 'generic' }) {
  const t = useTranslations('Cart');
  return (
    <Alert variant="destructive">
      <AlertDescription>{t(`loadErrors.${messageKey}`)}</AlertDescription>
    </Alert>
  );
}
