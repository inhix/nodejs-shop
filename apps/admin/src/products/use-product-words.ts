import type { AdminProductSummary, AdminVariant, Measure, Money } from '@shop/contracts';
import { formatLength, formatMoney, perMetre } from '@shop/ui';
import { useFormatter, useLocale, useTranslations } from 'next-intl';

/** Prices and amounts as staff read them: fabric in metres, everything else in pieces. */
export function useProductWords() {
  const t = useTranslations('Products');
  const locale = useLocale();
  const format = useFormatter();
  const amount = (measure: Measure, quantity: number): string =>
    measure === 'length' ? formatLength(quantity, locale) : t('pieces', { count: quantity });
  const unit = (measure: Measure): string => (measure === 'length' ? perMetre(locale) : '');
  const money = (value: Money) => formatMoney(value, locale);
  return {
    amount,
    /** A day (`YYYY-MM-DD`) as staff read it. */
    day: (value: string): string =>
      format.dateTime(new Date(`${value}T12:00:00Z`), {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }),
    /** As staff enter it: per piece, or per metre of fabric. */
    money: (value: Money, measure: Measure): string => `${money(value)}${unit(measure)}`,
    price: ({ pricePerMetre, price, measure }: AdminVariant): string =>
      `${money(pricePerMetre ?? price)}${unit(measure)}`,
    priceRange: ({ price: { from, to }, measure }: AdminProductSummary): string =>
      `${from.amount === to.amount ? money(from) : t('priceRange', { from: money(from), to: money(to) })}${unit(measure)}`,
    /** What cannot be bought now; `undefined` when everything can. */
    soldOut: ({ stock, variantCount }: AdminProductSummary): string | undefined => {
      if (stock.soldOutVariants === 0) return undefined;
      return stock.soldOutVariants === variantCount
        ? t('soldOut')
        : t('partlySoldOut', { count: stock.soldOutVariants, all: variantCount });
    },
  };
}
