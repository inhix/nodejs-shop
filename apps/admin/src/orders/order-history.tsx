import type { AdminOrder } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { OrderSection } from './order-section';
import { useOrderTime } from './use-order-time';

/** Steps whose status alone does not say what happened, e.g. a cancel nobody asked for. */
const EXPLAINED = {
  switched_to_cod: 'events.switched_to_cod',
  reservation_expired: 'events.reservation_expired',
  parcel_returned: 'events.parcel_returned',
  return_received: 'events.return_received',
} as const;

const isExplained = (event: string): event is keyof typeof EXPLAINED =>
  Object.hasOwn(EXPLAINED, event);

/** What happened to the order, oldest first: when, who did it, and staff's reason. */
export function OrderHistory({ timeline }: Pick<AdminOrder, 'timeline'>) {
  const t = useTranslations('Order');
  const status = useTranslations('OrderStatus');
  const time = useOrderTime();
  return (
    <OrderSection id="order-history" title={t('history')}>
      <ol className="flex flex-col divide-y border-y">
        {timeline.map((step) => (
          <li key={`${step.event}-${step.at}`} className="flex flex-col gap-0.5 py-2">
            <div className="flex flex-wrap justify-between gap-x-4">
              <span className="font-medium">{status(step.status)}</span>
              <time dateTime={step.at} className="text-muted-foreground tabular-nums">
                {time(step.at)}
              </time>
            </div>
            <div className="text-muted-foreground">
              {step.actorName ?? t(`actors.${step.actorType}`)}
              {isExplained(step.event) && ` · ${t(EXPLAINED[step.event])}`}
            </div>
            {step.note !== null && (
              <p className="break-words">{t('reason', { note: step.note })}</p>
            )}
          </li>
        ))}
      </ol>
    </OrderSection>
  );
}
