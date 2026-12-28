import type { AdminOverview } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useProductWords } from '../products/use-product-words';

interface StockListProps {
  name: 'low' | 'soldOut';
  stock: AdminOverview['stock']['low'];
}

/** Variants on sale that run out, each a link to its product, where staff set the stock. */
export function StockList({ name, stock: { count, items } }: StockListProps) {
  const t = useTranslations('Overview.stock');
  const { amount } = useProductWords();
  if (count === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t(name, { count })}</h3>
      <ul className="flex flex-col divide-y border-y text-sm">
        {items.map((item) => (
          <li key={item.sku}>
            <Link
              href={`/products/${item.productId}`}
              className="flex items-baseline justify-between gap-4 px-2 py-2 hover:bg-secondary"
            >
              <span className="min-w-0 break-words">
                <span className="font-medium">
                  {[item.productName, ...Object.values(item.attributes)].join(', ')}
                </span>{' '}
                <span className="text-muted-foreground">{item.sku}</span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                {amount(item.measure, item.available)}
                {item.waiting > 0 && (
                  <span className="block font-medium">{t('waiting', { count: item.waiting })}</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {count > items.length && (
        <p className="text-sm text-muted-foreground">
          {t('more', { count: count - items.length })}
        </p>
      )}
    </div>
  );
}
