import type { AdminDiscountCode } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { discountState } from './discount-state';

/** Whether a code works now; filled when it does not. */
export function DiscountBadge({ code }: { code: AdminDiscountCode }) {
  const t = useTranslations('Discounts');
  const state = discountState(code);
  return (
    <Badge variant={state === 'works' ? 'outline' : 'secondary'}>{t(`states.${state}`)}</Badge>
  );
}
