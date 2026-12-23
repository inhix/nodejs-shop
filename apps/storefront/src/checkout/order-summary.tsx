import type { Cart, Locale } from '@shop/contracts';
import { formatMoney, formatQuantity } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { LineName } from '../cart/line-name';

/**
 * The cart as the API priced it (#326): its lines and their subtotal. The checkout form adds the
 * discount and the total to pay below it (#330). Amounts are the API's.
 */
export function OrderSummary({ cart, locale }: { cart: Cart; locale: Locale }) {
  const t = useTranslations('Checkout');
  return (
    <section aria-labelledby="checkout-summary" className="flex flex-col gap-3">
      <h2 id="checkout-summary" className="text-xl font-semibold">
        {t('summary')}
      </h2>
      <ul className="flex flex-col gap-2 text-sm">
        {cart.lines.map((line) => (
          <li key={`${line.kind}-${line.variantId}`} className="flex justify-between gap-4">
            <span>
              <LineName kind={line.kind} name={line.name} />
              {Object.values(line.attributes).length > 0 &&
                ` (${Object.values(line.attributes).join(' / ')})`}{' '}
              {formatQuantity(line.measure, line.quantity, locale)}
            </span>
            <span className="tabular-nums">{formatMoney(line.lineTotal, locale)}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-between gap-4 border-t pt-3">
        <span>{t('itemsTotal')}</span>
        <span className="tabular-nums">{formatMoney(cart.subtotal, locale)}</span>
      </div>
    </section>
  );
}
