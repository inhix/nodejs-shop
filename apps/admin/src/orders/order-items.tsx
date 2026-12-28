import type { AdminOrder } from '@shop/contracts';
import { formatMoney, formatQuantity, perMetre } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from 'next-intl';

import { OrderSection } from './order-section';

type Item = AdminOrder['items'][number];

/** What to pack, as it was bought, and what the customer pays for it. */
export function OrderItems({ order }: { order: AdminOrder }) {
  const t = useTranslations('Order');
  const locale = useLocale();
  const total = 'flex justify-between gap-4';
  return (
    <OrderSection id="order-items" title={t('items')}>
      <ul className="flex flex-col divide-y border-y border-t-foreground">
        {order.items.map((item) => (
          <li key={`${item.kind}-${item.variantId}`} className="flex justify-between gap-4 py-3">
            <div className="min-w-0">
              <div className="font-medium">
                {item.kind === 'sample' ? t('sampleName', { name: item.name }) : item.name}
              </div>
              <div className="break-words text-muted-foreground">
                {[item.sku, ...Object.values(item.attributes)].join(' · ')}
              </div>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <div className="font-medium">
                {formatQuantity(item.measure, item.quantity, locale)}
              </div>
              <div className="text-muted-foreground">{price(item, locale)}</div>
              <div>{formatMoney(item.lineTotal, locale)}</div>
            </div>
          </li>
        ))}
      </ul>
      <dl className="flex flex-col gap-1 bg-muted px-4 py-3 tabular-nums">
        {(order.discount.amount > 0 || order.discountCode !== null) && (
          <>
            <div className={total}>
              <dt>{t('subtotal')}</dt>
              <dd>{formatMoney(order.subtotal, locale)}</dd>
            </div>
            <div className={total}>
              <dt>
                {order.discountCode === null
                  ? t('discount')
                  : t('discountCode', { code: order.discountCode })}
              </dt>
              <dd>−{formatMoney(order.discount, locale)}</dd>
            </div>
          </>
        )}
        {order.shipping.amount > 0 && (
          <div className={total}>
            <dt>{t('shipping')}</dt>
            <dd>{formatMoney(order.shipping, locale)}</dd>
          </div>
        )}
        <div className={`${total} text-base font-semibold`}>
          <dt>{t('total')}</dt>
          <dd>{formatMoney(order.total, locale)}</dd>
        </div>
      </dl>
    </OrderSection>
  );
}

/** Fabric by the metre, everything else by the piece. */
function price(item: Item, locale: Locale): string {
  return item.pricePerMetre === null
    ? formatMoney(item.unitPrice, locale)
    : `${formatMoney(item.pricePerMetre, locale)}${perMetre(locale)}`;
}
