import type { Locale, Measure, ProductSale } from '@shop/contracts';
import { cn, formatMoney, perMetre } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** Two rows of stitches along the edges, as on a sewn-in label. */
const STITCHES = 'border-dashed border-primary-foreground/70';

/**
 * "−20%" with a real minus sign, on a red ribbon with cut ends: it hangs from the top of a card's
 * photo, or lies beside a price. Nothing for less than one percent.
 */
export function SaleBadge({ sale, shape }: { sale: ProductSale; shape: 'hanging' | 'lying' }) {
  if (sale.percent < 1) return null;
  const hanging = shape === 'hanging';
  return (
    <span
      className={cn(
        'bg-primary font-heading font-bold text-primary-foreground tabular-nums',
        hanging
          ? 'absolute top-0 left-3 px-1 pb-3.5 text-xl [clip-path:polygon(0_0,100%_0,100%_100%,50%_calc(100%-0.75rem),0_100%)] max-md:left-2 max-md:pb-3 max-md:text-base'
          : 'inline-block py-1 pr-4 pl-1 text-lg [clip-path:polygon(0_0,100%_0,calc(100%-0.625rem)_50%,100%_100%,0_100%)]',
      )}
    >
      <span
        className={cn(
          'block leading-none',
          STITCHES,
          hanging
            ? 'border-x px-2 pt-4 pb-2.5 max-md:px-1.5 max-md:pt-3 max-md:pb-2'
            : 'border-y px-1.5 py-1',
        )}
      >
        −{sale.percent}%
      </span>
    </span>
  );
}

/** The normal price, crossed out; its meaning is said to who cannot see the line. */
export function OldPrice({
  sale,
  measure,
  locale,
  className,
}: {
  sale: ProductSale;
  measure: Measure;
  locale: Locale;
  className?: string;
}) {
  const t = useTranslations('Sale');
  return (
    <span className={cn('font-normal text-muted-foreground tabular-nums', className)}>
      <span className="sr-only">{t('oldPrice')} </span>
      <s>
        {formatMoney(sale.oldPrice, locale)}
        {measure === 'length' && perMetre(locale)}
      </s>
    </span>
  );
}
