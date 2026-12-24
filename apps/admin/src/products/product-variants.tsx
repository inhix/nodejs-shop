import type { AdminProduct } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { useProductWords } from './use-product-words';

/** Each variant's SKU, price and stock, to read (#454). Changing them comes with 6c-2 (#323). */
export function ProductVariants({ variants }: { variants: AdminProduct['variants'] }) {
  const t = useTranslations('Product');
  const { amount, price } = useProductWords();
  return (
    <section aria-labelledby="product-variants" className="flex flex-col gap-2 text-sm">
      <h2 id="product-variants" className="text-lg font-semibold">
        {t('variants')}
      </h2>
      <ul className="flex flex-col divide-y border-y border-t-foreground">
        {variants.map((variant) => (
          <li key={variant.id} className="flex justify-between gap-4 py-3">
            <div className="min-w-0">
              <div className="font-medium break-words">
                {Object.values(variant.attributes).join(', ') || t('onlyVariant')}
              </div>
              <div className="break-words text-muted-foreground">{variant.sku}</div>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <div className="font-medium">{price(variant)}</div>
              <div>
                {t('available', { amount: amount(variant.measure, variant.stock.available) })}
              </div>
              {variant.stock.reserved > 0 && (
                <div className="text-muted-foreground">
                  {t('reserved', { amount: amount(variant.measure, variant.stock.reserved) })}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
