'use client';

import { cn } from '@shop/ui';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState, useSyncExternalStore } from 'react';

/** On a phone, a long list shows this many rows until "Усі характеристики" (owner, #385). */
export const PHONE_VISIBLE_SPECS = 5;

const noSubscription = () => () => undefined;

/**
 * A product's spec rows. Below 768 px, where the list is one column, a list longer than
 * `fold` rows shows the first `PHONE_VISIBLE_SPECS` and "Усі характеристики (N)", which opens the
 * rest and turns into "Згорнути". From 768 px every row shows (two columns when long). The
 * server sends every row, so without scripts nothing is hidden.
 */
export function SpecRows({
  rows,
  fold,
  twoColumns,
}: {
  rows: readonly { key: string; label: string; value: string }[];
  /** Rows a phone shows whole; a longer list folds. */
  fold: number;
  twoColumns: boolean;
}) {
  const t = useTranslations('Product.specs');
  const id = useId();
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const [open, setOpen] = useState(false);
  const foldable = hydrated && rows.length > fold;
  const folded = foldable && !open;
  return (
    <>
      <dl
        id={id}
        className={cn(
          'border-t border-foreground text-[0.9375rem]',
          twoColumns && 'md:columns-2 md:gap-x-12',
        )}
      >
        {rows.map((row, index) => (
          <div
            key={row.key}
            className={cn(
              'flex break-inside-avoid justify-between gap-6 border-b py-3',
              folded && index >= PHONE_VISIBLE_SPECS && 'max-md:hidden',
            )}
          >
            <dt className="font-semibold">{row.label}</dt>
            <dd className="text-right text-muted-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
      {foldable && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
          }}
          className="inline-flex h-11 items-center gap-1.5 self-start font-semibold underline underline-offset-4 md:hidden"
        >
          {open ? t('less') : t('all', { count: rows.length })}
          <ChevronDown aria-hidden="true" className={cn('size-4', open && 'rotate-180')} />
        </button>
      )}
    </>
  );
}
