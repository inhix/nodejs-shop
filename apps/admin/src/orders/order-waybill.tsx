import type { AdminOrder, AdminShipment, WaybillPrintFormat } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useFormatter, useLocale, useTranslations } from 'next-intl';

import { PrintForm } from '../waybills/print-form';
import { isKnownCarrierError } from './carrier-error';
import { missingWaybillButton } from './missing-buttons';
import { OrderSection } from './order-section';
import { useOrderTime } from './use-order-time';
import { WaybillForms } from './waybill-forms';

interface OrderWaybillProps {
  order: AdminOrder;
  /** What this browser printed last. */
  printFormat: WaybillPrintFormat;
}

/** The order's latest Nova Poshta waybill, where its parcel is, and what staff can do with it. */
export function OrderWaybill({ order, printFormat }: OrderWaybillProps) {
  const t = useTranslations('OrderWaybill');
  const tRefusal = useTranslations('Waybill.refusals');
  const { shipment } = order;
  const missing = missingWaybillButton(order);
  return (
    <OrderSection id="order-waybill" title={t('title')}>
      {shipment === null ? (
        <p className="text-muted-foreground">{t('none')}</p>
      ) : (
        <Waybill shipment={shipment} />
      )}
      {/* Until the parcel is handed over; a cancelled order's must not be sent. */}
      {shipment?.status === 'created' && order.status === 'fulfilling' && (
        <PrintForm orderIds={[order.id]} format={printFormat} />
      )}
      {/* In one place with or without a waybill: the first one must not lose the form's result. */}
      <WaybillForms
        orderId={order.id}
        allowed={order.allowedActions}
        shipment={shipment}
        toLocker={order.delivery?.kind === 'locker'}
      />
      {missing !== undefined && <p className="text-muted-foreground">{tRefusal(missing)}</p>}
    </OrderSection>
  );
}

function Waybill({ shipment }: { shipment: AdminShipment }) {
  const t = useTranslations('OrderWaybill');
  const locale = useLocale();
  const time = useOrderTime();
  const format = useFormatter();
  const { lengthCm, widthCm, heightCm } = shipment;
  const muted = 'text-muted-foreground';
  return (
    <>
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
        <ul>
          {shipment.errorCodes.map((code) => (
            <li key={code} className="break-words">
              {isKnownCarrierError(code) ? t(`errors.${code}`) : t('unknownError', { code })}
            </li>
          ))}
        </ul>
      )}
      {shipment.status === 'failed' && shipment.errorCodes.length === 0 && <p>{t('noReason')}</p>}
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
        <p className={muted}>{t('cost', { amount: formatMoney(shipment.deliveryCost, locale) })}</p>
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
    </>
  );
}
