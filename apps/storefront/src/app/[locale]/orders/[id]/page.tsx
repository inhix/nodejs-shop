import { randomUUID } from 'node:crypto';

import { checkoutOptionsSchema } from '@shop/contracts';
import { Alert, AlertDescription, formatMoney } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { getApiClient } from '../../../../api-client';
import { load } from '../../../../api-error/api-result';
import { getOrder } from '../../../../checkout/order-access';
import { OrderPayForm } from '../../../../checkout/order-pay-form';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Order' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * An order (#328, decision 2): where the bank sends the customer back and a cash-on-delivery
 * order lands. Its status, payment, items, total and pickup point, and "Оплатити" for a card
 * order still waiting for payment. The bank's return is never taken as payment: only the
 * provider confirms it (ADR 0019). 5f adds cancel, cash on delivery instead, waiting for the
 * bank, "Купити знову" and opening guest orders from the email's link.
 */
export default async function OrderPage({
  params,
  searchParams,
}: PageProps<'/[locale]/orders/[id]'>) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const locale = await getLocale();
  const t = await getTranslations('Order');
  const found = await getOrder(id, locale);
  if (found === null || (!found.ok && found.error.status === 404)) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="text-3xl font-semibold">{t('title')}</h1>
        <p>{t('noAccess')}</p>
      </div>
    );
  }
  if (!found.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const order = found.data;
  const paymentFailed = (await searchParams).payment === 'failed';
  const canPay = order.status === 'pending_payment' && order.paymentMethod === 'card';
  const providers = canPay ? await cardProviders() : [];
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-semibold">{t('number', { number: order.number })}</h1>
        <p className="text-lg">{t(`status.${order.status}`)}</p>
        <p className="text-sm text-muted-foreground">{t(`payment.${order.payment.state}`)}</p>
      </div>
      {paymentFailed && canPay && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{t('paymentFailed')}</AlertDescription>
        </Alert>
      )}
      {canPay && order.paymentDueAt !== null && (
        <section aria-labelledby="order-pay" className="flex flex-col gap-3">
          <h2 id="order-pay" className="text-xl font-semibold">
            {t('payTitle')}
          </h2>
          <p className="text-sm">
            {t('payBefore', {
              time: new Intl.DateTimeFormat(locale, {
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Europe/Kyiv',
              }).format(new Date(order.paymentDueAt)),
            })}
          </p>
          <OrderPayForm orderId={order.id} providers={providers} initialKey={randomUUID()} />
        </section>
      )}
      <section aria-labelledby="order-items" className="flex flex-col gap-2">
        <h2 id="order-items" className="text-xl font-semibold">
          {t('items')}
        </h2>
        <ul className="flex flex-col gap-1 text-sm">
          {order.items.map((item) => (
            <li key={item.variantId} className="flex justify-between gap-4">
              <span>
                {item.name}
                {Object.values(item.attributes).length > 0 &&
                  ` (${Object.values(item.attributes).join(' / ')})`}{' '}
                × {item.quantity}
              </span>
              <span className="tabular-nums">{formatMoney(item.lineTotal, locale)}</span>
            </li>
          ))}
        </ul>
        <p className="flex justify-between gap-4 border-t pt-2 font-semibold">
          <span>{t('total')}</span>
          <span className="tabular-nums">{formatMoney(order.total, locale)}</span>
        </p>
      </section>
      {order.delivery !== null && (
        <section aria-labelledby="order-delivery" className="flex flex-col gap-1 text-sm">
          <h2 id="order-delivery" className="text-xl font-semibold">
            {t('delivery')}
          </h2>
          <p>{order.delivery.name}</p>
          <p className="text-muted-foreground">{order.delivery.shortAddress}</p>
        </section>
      )}
    </div>
  );
}

/** The card providers switched on now; none when the API cannot say. */
async function cardProviders() {
  const client = await getApiClient();
  const options = await load(checkoutOptionsSchema, () => client.GET('/store/checkout/options'));
  return options.ok ? options.data.cardProviders : [];
}
