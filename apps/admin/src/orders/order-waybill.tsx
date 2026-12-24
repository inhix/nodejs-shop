import type { AdminOrder } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useFormatter, useTranslations } from 'next-intl';

import { OrderSection } from './order-section';
import { useOrderTime } from './use-order-time';

/** The order's latest Nova Poshta waybill and where its parcel is. */
export function OrderWaybill({ shipment }: Pick<AdminOrder, 'shipment'>) {
  const t = useTranslations('OrderWaybill');
  const time = useOrderTime();
  const format = useFormatter();
  if (shipment === null) {
    return (
      <OrderSection id="order-waybill" title={t('title')}>
        <p className="text-muted-foreground">{t('none')}</p>
      </OrderSection>
    );
  }
  const { lengthCm, widthCm, heightCm } = shipment;
  const muted = 'text-muted-foreground';
  return (
    <OrderSection id="order-waybill" title={t('title')}>
      <p className="font-medium">
        {shipment.waybillNumber !== null && (
          <span className="tabular-nums">{shipment.waybillNumber} · </span>
        )}
        {t(`status.${shipment.status}`)}
      </p>
      {shipment.carrierStatus !== null && (
        <p>
          {t('carrierSays', { status: shipment.carrierStatus })}
          {shipment.lastTrackedAt !== null && (
            <span className={muted}> ({time(shipment.lastTrackedAt)})</span>
          )}
        </p>
      )}
      {shipment.errorCodes.length > 0 && (
        <p className="break-words">{t('errors', { codes: shipment.errorCodes.join(', ') })}</p>
      )}
      {shipment.returnWaybillNumber !== null && (
        <p>{t('returnWaybill', { number: shipment.returnWaybillNumber })}</p>
      )}
      <p className={muted}>
        {t('parcel', {
          weight: format.number(shipment.weightKg),
          size: `${String(lengthCm)} × ${String(widthCm)} × ${String(heightCm)}`,
        })}
      </p>
      {shipment.deliveryCost !== null && (
        <p className={muted}>{t('cost', { amount: formatMoney(shipment.deliveryCost, 'uk') })}</p>
      )}
      {shipment.estimatedDeliveryDate !== null && (
        <p className={muted}>
          {t('estimated', {
            // Noon, so the day is the same in every time zone near Kyiv's.
            day: format.dateTime(new Date(`${shipment.estimatedDeliveryDate}T12:00:00Z`), {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            }),
          })}
        </p>
      )}
    </OrderSection>
  );
}
