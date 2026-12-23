import type { Cart } from '@shop/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  formatLength,
  formatMoney,
} from '@shop/ui';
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

/** A line's picture is drawn 80 px wide, 96 px from 768 px. */
const LINE_IMAGE_SIZES = '96px';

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
        <Link href="/catalog" className={buttonVariants({ className: 'h-12 px-6' })}>
          {t('browse')}
        </Link>
      </div>
    );
  }
  const orderable = cart.lines.every((line) => line.status === 'ok');
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem] lg:gap-12">
      <ul
        className="flex flex-col divide-y self-start border-y border-t-foreground"
        aria-label={t('lines')}
      >
        {cart.lines.map((line) => {
          const rules = lineRules(line);
          const name = line.kind === 'sample' ? t('sampleName', { name: line.name }) : line.name;
          const attributes = Object.values(line.attributes);
          return (
            <li key={`${line.kind}-${line.variantId}`} className="flex gap-4 py-5">
              <div className="relative aspect-square w-20 shrink-0 overflow-hidden border bg-muted md:w-24">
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
                      className="font-semibold underline-offset-4 hover:underline"
                    >
                      {name}
                    </Link>
                    {attributes.length > 0 && (
                      <p className="text-sm text-muted-foreground">{attributes.join(' / ')}</p>
                    )}
                    <p className="text-sm text-muted-foreground">
                      {line.kind === 'sample'
                        ? t('sampleSize')
                        : line.pricePerMetre === null
                          ? t('unitPrice', { price: formatMoney(line.unitPrice, locale) })
                          : t('unitPricePerMetre', {
                              price: formatMoney(line.pricePerMetre, locale),
                            })}
                    </p>
                  </div>
                  <p className="text-lg font-bold tabular-nums">
                    {rules.inTotal ? formatMoney(line.lineTotal, locale) : '—'}
                  </p>
                </div>
                {rules.notice !== null && (
                  <p className="text-sm font-medium text-destructive">
                    {t(`lineNotices.${rules.notice}`)}
                  </p>
                )}
                <CartLineControls
                  kind={line.kind}
                  variantId={line.variantId}
                  name={name}
                  quantityText={
                    line.measure === 'length'
                      ? formatLength(line.quantity, locale)
                      : String(line.quantity)
                  }
                  rules={rules}
                  fixLabel={
                    rules.fixTo === null
                      ? null
                      : t('fixLength', { length: formatLength(rules.fixTo, locale) })
                  }
                />
              </div>
            </li>
          );
        })}
      </ul>
      <section
        aria-labelledby="cart-summary"
        // Cream, as E1 keeps for panels without fabric (#361, decision 6).
        className="flex flex-col gap-4 self-start bg-muted p-6"
      >
        <h2 id="cart-summary" className="text-xl font-semibold">
          {t('summary')}
        </h2>
        <div className="flex justify-between gap-4">
          <span>{t('subtotal')}</span>
          <span className="text-lg font-bold tabular-nums">
            {formatMoney(cart.subtotal, locale)}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">{t('delivery')}</p>
        {/* Checkout only when every line can be ordered as it is (#326, decision 6). */}
        {orderable ? (
          <Link href="/checkout" className={buttonVariants({ className: 'h-12' })}>
            {t('checkout')}
          </Link>
        ) : (
          <>
            <Button disabled aria-describedby="checkout-note" className="h-12">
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
