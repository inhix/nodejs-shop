import { useTranslations } from 'next-intl';

import { OrderSection } from './order-section';

/** What the customer asked for (#705): above the buttons, so nobody cuts the fabric before reading. */
export function OrderCustomerNote({ note }: { note: string | null }) {
  const t = useTranslations('Order');
  return note === null ? null : (
    <OrderSection id="order-customer-note" title={t('customerNote')}>
      <p className="border-l-4 border-foreground bg-muted px-4 py-3 text-base break-words whitespace-pre-line">
        {note}
      </p>
    </OrderSection>
  );
}
