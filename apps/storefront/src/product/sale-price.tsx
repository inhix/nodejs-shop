import type { Locale, Measure, ProductSale } from '@shop/contracts';
import { cn, formatMoney, perMetre } from '@shop/ui';
import { useTranslations } from 'next-intl';

/** "−20%" with a real minus sign, in ink: red is for actions (#361). Nothing for less than one percent. */
export function SaleBadge({ sale, className }: { sale: ProductSale; className?: string }) {
  if (sale.percent < 1) return null;
  return (
    <span
      className={cn(
        'bg-foreground px-1.5 py-0.5 text-sm font-semibold text-background tabular-nums',
        className,
      )}
    >
      −{sale.percent}%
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
