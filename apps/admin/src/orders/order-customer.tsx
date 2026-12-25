import type { AdminOrder } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { CodBlockForms } from './cod-block-forms';
import { DeliveryForm } from './delivery-form';
import { OrderSection } from './order-section';
import { PhoneLink } from './phone-link';

/** Who ordered, and how to reach them. */
export function OrderCustomer({ order }: { order: AdminOrder }) {
  const t = useTranslations('Order');
  const { lastName, firstName, paternalName, phone, email, userId } = order.customer;
  return (
    <OrderSection id="order-customer" title={t('customer')}>
      <p className="font-medium">
        {[lastName, firstName, paternalName].filter((part) => part !== null).join(' ')}
      </p>
      <p>
        <PhoneLink phone={phone} />
      </p>
      <p>
        <a
          href={`mailto:${email}`}
          className="break-all text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          {email}
        </a>
      </p>
      <p className="text-muted-foreground">
        {t(userId === null ? 'guest' : 'account')} · {t(`language.${order.locale}`)}
      </p>
      <CodBlockForms phone={phone} userId={userId} blocks={order.codBlocks} />
    </OrderSection>
  );
}

/** Where the parcel goes, and the form to correct it until a waybill exists (#470 S5). */
export function OrderDelivery({ order }: { order: AdminOrder }) {
  const t = useTranslations('Order');
  const { delivery } = order;
  return (
    <OrderSection id="order-delivery" title={t('delivery')}>
      {delivery === null ? (
        <p className="text-muted-foreground">{t('noDelivery')}</p>
      ) : (
        <>
          <p className="font-medium">{delivery.name}</p>
          <p className="text-muted-foreground">
            {t('region', { city: delivery.city, region: delivery.region })}
          </p>
        </>
      )}
      <DeliveryForm
        orderId={order.id}
        customer={order.customer}
        delivery={delivery}
        cod={order.paymentMethod === 'cod'}
        allowed={order.allowedActions.includes('change_delivery')}
      />
    </OrderSection>
  );
}
