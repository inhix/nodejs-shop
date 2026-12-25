import type { AdminOrder } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { missingButton } from './missing-buttons';

/** Says why a button is missing, so staff need not guess or ask a developer (#477 V15). */
export function OrderHints({ order }: { order: AdminOrder }) {
  const t = useTranslations('OrderActions.missing');
  const missing = missingButton(order);
  return missing === undefined ? null : (
    <p className="text-sm text-muted-foreground">{t(missing)}</p>
  );
}
