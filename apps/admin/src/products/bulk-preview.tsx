'use client';

import type { BulkProductPreviewItem, Money } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { CategoryOption } from '../categories/category-tree';
import { priceLines } from './bulk-edit';
import type { PreviewSale } from './bulk-edit';
import { useProductWords } from './use-product-words';

interface BulkPreviewProps {
  items: readonly BulkProductPreviewItem[];
  categories: readonly CategoryOption[];
  busy: boolean;
  onSave: (items: readonly BulkProductPreviewItem[]) => void;
}

/** Every product with its old and new value; those that should stay as they are can be left out. */
export function BulkPreview({ items, categories, busy, onSave }: BulkPreviewProps) {
  const t = useTranslations('BulkProducts');
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const possible = items.filter(({ problem }) => problem === null);
  const same = items.filter(({ problem }) => problem !== null);
  const chosen = possible.filter(({ productId }) => !left.has(productId));
  return (
    <>
      {possible.length === 0 ? (
        <p>{t(items.length === 0 ? 'gone' : 'nothing')}</p>
      ) : (
        <>
          <ul className="flex flex-col divide-y border-y text-sm">
            {possible.map((item) => (
              <li key={item.productId}>
                <label className="flex items-start gap-3 py-3">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0"
                    checked={!left.has(item.productId)}
                    disabled={busy}
                    onChange={({ target }) => {
                      const next = new Set(left);
                      if (target.checked) next.delete(item.productId);
                      else next.add(item.productId);
                      setLeft(next);
                    }}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-medium break-words">{item.name.uk}</span>
                    <NewValues item={item} categories={categories} />
                    {item.warnings.map((warning) => (
                      <span key={warning} className="text-destructive">
                        {t(`warnings.${warning}`)}
                      </span>
                    ))}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button
            className="h-10 self-start px-4"
            disabled={busy || chosen.length === 0}
            onClick={() => {
              onSave(chosen);
            }}
          >
            {busy ? t('working') : t('save', { count: chosen.length })}
          </Button>
        </>
      )}
      {same.length > 0 && (
        <details open={possible.length === 0} className="text-sm">
          <summary className="cursor-pointer py-1 underline underline-offset-4">
            {t('same', { count: same.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {same.map(({ productId, name, problem }) => (
              <li key={productId}>
                {name.uk}
                {problem !== null && (
                  <span className="text-muted-foreground"> — {t(`reasons.${problem}`)}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** The change in one or more lines: "239,00 ₴ → 263,00 ₴". */
function NewValues({
  item,
  categories,
}: Pick<BulkPreviewProps, 'categories'> & { item: BulkProductPreviewItem }) {
  const t = useTranslations('BulkProducts');
  const tStatus = useTranslations('ProductStatus');
  const { day, money } = useProductWords();
  const { before, after, measure } = item;
  const lines = priceLines(item);
  if (lines.length > 0) {
    // "500,00 ₴/м → 400,00 ₴/м, 08.01.2027 – 15.01.2027"; without a sale, the normal price.
    const onSale = (sale: PreviewSale | undefined, normal: Money) =>
      sale === null || sale === undefined
        ? money(normal, measure)
        : t('onSale', {
            price: money(sale.price, measure),
            from: day(sale.startsOn),
            to: day(sale.endsOn),
          });
    return lines.map(({ before: old, after: next, sale, skus }) => (
      <span key={skus[0]} className="flex flex-wrap gap-x-2">
        <Change from={onSale(sale?.before, old)} to={onSale(sale?.after, next)} />
        {lines.length > 1 && <span className="text-muted-foreground">{skus.join(', ')}</span>}
      </span>
    ));
  }
  if (after.status !== undefined && before.status !== undefined) {
    return <Change from={tStatus(before.status)} to={tStatus(after.status)} />;
  }
  if (after.categoryId !== undefined) {
    const name = (id?: string) => categories.find((category) => category.id === id)?.name ?? '—';
    return <Change from={name(before.categoryId)} to={name(after.categoryId)} />;
  }
  const sample = (price: typeof after.samplePrice) =>
    price === null || price === undefined ? t('noSamples') : money(price, 'piece');
  return <Change from={sample(before.samplePrice)} to={sample(after.samplePrice)} />;
}

function Change({ from, to }: { from: string; to: string }) {
  const t = useTranslations('BulkProducts');
  return (
    <span className="tabular-nums">
      <span className="text-muted-foreground">{from}</span>
      <span aria-hidden> → </span>
      <span className="sr-only">{t('becomes')}</span>
      <span className="font-medium">{to}</span>
    </span>
  );
}
