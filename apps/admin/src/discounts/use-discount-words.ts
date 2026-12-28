import type { AdminDiscountCode } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';

import { daysOf } from './discount-input';

/** `2026-12-24` as staff read it: "24.12.2026". */
const dayText = (day: string) => day.split('-').toReversed().join('.');

/** Writes a code's rules in words, the same in the list and on its page. */
export function useDiscountWords() {
  const t = useTranslations('Discounts');
  const locale = useLocale();
  return {
    off: ({ value }: Pick<AdminDiscountCode, 'value'>) =>
      value.kind === 'percent'
        ? `−${String(value.percent)}%`
        : `−${formatMoney({ amount: value.amount, currency: 'UAH' }, locale)}`,
    minOrder: ({ minOrder }: Pick<AdminDiscountCode, 'minOrder'>) =>
      minOrder.amount === 0 ? undefined : t('minOrder', { amount: formatMoney(minOrder, locale) }),
    days: (code: Pick<AdminDiscountCode, 'startsAt' | 'endsAt'>) => {
      const { startsOn, endsOn } = daysOf(code);
      const from = dayText(startsOn);
      const to = dayText(endsOn);
      if (startsOn === '' && endsOn === '') return t('days.always');
      if (startsOn === '') return t('days.to', { to });
      if (endsOn === '') return t('days.from', { from });
      return from === to ? from : t('days.both', { from, to });
    },
    uses: ({
      redemptionCount: count,
      maxRedemptions: max,
    }: Pick<AdminDiscountCode, 'redemptionCount' | 'maxRedemptions'>) =>
      max === null ? String(count) : t('usesOf', { count, max }),
  };
}
