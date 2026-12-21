import type { Cart, Locale } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** The cart as the API priced it, beside the checkout form (#326): amounts are the API's. */
export function OrderSummary({ cart, locale }: { cart: Cart; locale: Locale }) {
  const t = useTranslations('Checkout');
  return (
    <section
      aria-labelledby="checkout-summary"
      className="flex flex-col gap-3 self-start rounded-lg border p-4"
    >
      <h2 id="checkout-summary" className="text-lg font-semibold">
        {t('summary')}
      </h2>
      <ul className="flex flex-col gap-2 text-sm">
        {cart.lines.map((line) => (
          <li key={line.variantId} className="flex justify-between gap-4">
            <span>
              {line.name}
              {Object.values(line.attributes).length > 0 &&
                ` (${Object.values(line.attributes).join(' / ')})`}{' '}
              × {line.quantity}
            </span>
            <span className="tabular-nums">{formatMoney(line.lineTotal, locale)}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-between gap-4 border-t pt-3 font-semibold">
        <span>{t('subtotal')}</span>
        <span className="tabular-nums">{formatMoney(cart.subtotal, locale)}</span>
      </div>
      <p className="text-sm text-muted-foreground">{t('deliveryNote')}</p>
    </section>
  );
}
