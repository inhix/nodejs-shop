import { randomUUID } from 'node:crypto';

import { checkoutOptionsSchema } from '@shop/contracts';
import { Alert, AlertDescription, formatMoney, formatQuantity } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { getApiClient } from '../../../../api-client';
import { load } from '@shop/next-session/api-result';
import { getOrder } from '../../../../checkout/order-access';
import { OrderEmailLink } from '../../../../checkout/order-email-link';
import { LineName } from '../../../../cart/line-name';
import { BuyAgainForm, CancelOrderForm, SwitchToCodForm } from '../../../../checkout/order-forms';
import { orderPageActions, orderTime, paymentLine } from '../../../../checkout/order-page-rules';
import { getContactLinks } from '../../../../contact/contact-links';
import { QuestionsLine } from '../../../../contact/questions-line';
import { OrderPayForm } from '../../../../checkout/order-pay-form';
import { PaymentWait } from '../../../../checkout/payment-wait';
import { siteLocale } from '../../../../i18n/site-locale';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Order' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * An order (#328, #334): where the bank sends the customer back, a cash-on-delivery order lands
 * and the email's link opens. Its status, payment, items, total, pickup point and history, and
 * what can be done now: pay, pay on delivery instead, cancel, or buy again. The bank's return is
 * never taken as payment: only the provider confirms it (ADR 0019), so while the latest payment
 * is open the page re-checks for a minute before offering the actions again.
 */
export default async function OrderPage({
  params,
  searchParams,
}: PageProps<'/[locale]/orders/[id]'>) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const locale = await getLocale();
  const t = await getTranslations('Order');
  const [found, query] = await Promise.all([getOrder(id, locale), searchParams]);
  if (found === null || (!found.ok && found.error.status === 404)) {
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
          {t('title')}
        </h1>
        <OrderEmailLink orderId={id} needed />
        <p>{t('noAccess')}</p>
      </div>
    );
  }
  if (!found.ok) {
    return (
      // One failed check must not end the checking of a payment (#430 P16).
      <PaymentWait waiting={query.from === 'bank'}>
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      </PaymentWait>
    );
  }
  const order = found.data;
  const paymentFailed = query.payment === 'failed';
  const can = orderPageActions(order, query.from === 'bank');
  const canPay = can.pay;
  const payment = paymentLine(order);
  const [providers, contactLinks] = await Promise.all([
    canPay ? cardProviders() : [],
    getContactLinks(),
  ]);
  const time = (at: string) => orderTime(at, siteLocale(locale));
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <OrderEmailLink orderId={order.id} needed={false} />
      <div className="flex flex-col gap-1">
        <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
          {t('number', { number: order.number })}
        </h1>
        <p className="text-lg font-semibold">{t(`status.${order.status}`)}</p>
        {payment !== null && (
          <p className="text-sm text-muted-foreground">{t(`payment.${payment}`)}</p>
        )}
      </div>
      {query.placed === 'earlier' && (
        <Alert role="status">
          <AlertDescription>{t('placedEarlier')}</AlertDescription>
        </Alert>
      )}
      {paymentFailed && canPay && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{t('paymentFailed')}</AlertDescription>
        </Alert>
      )}
      <PaymentWait waiting={can.waitForBank}>
        {canPay && order.paymentDueAt !== null && (
          <section aria-labelledby="order-pay" className="flex flex-col gap-3">
            <h2 id="order-pay" className="text-2xl font-semibold">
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
            {can.switchToCod && <SwitchToCodForm orderId={order.id} />}
          </section>
        )}
        {can.cancel && <CancelOrderForm orderId={order.id} />}
      </PaymentWait>
      {can.buyAgain && <BuyAgainForm orderId={order.id} />}
      <section aria-labelledby="order-items" className="flex flex-col gap-2">
        <h2 id="order-items" className="text-2xl font-semibold">
          {t('items')}
        </h2>
        <ul className="flex flex-col divide-y border-y border-t-foreground text-sm">
          {order.items.map((item) => (
            <li key={`${item.kind}-${item.variantId}`} className="flex justify-between gap-4 py-3">
              <span>
                <LineName kind={item.kind} name={item.name} />
                {Object.values(item.attributes).length > 0 &&
                  ` (${Object.values(item.attributes).join(' / ')})`}{' '}
                {formatQuantity(item.measure, item.quantity, locale)}
              </span>
              <span className="tabular-nums">{formatMoney(item.lineTotal, locale)}</span>
            </li>
          ))}
        </ul>
        {/* Cream, as E1 keeps for panels without fabric (#361, decision 6). */}
        <div className="flex flex-col gap-2 bg-muted px-5 py-4">
          {order.discount.amount > 0 && (
            <p className="flex justify-between gap-4 text-sm">
              <span>{t('discount')}</span>
              <span className="tabular-nums">−{formatMoney(order.discount, locale)}</span>
            </p>
          )}
          <p className="flex justify-between gap-4 text-lg font-bold">
            <span>{t('total')}</span>
            <span className="tabular-nums">{formatMoney(order.total, locale)}</span>
          </p>
        </div>
      </section>
      {order.customerNote !== null && (
        <section aria-labelledby="order-note" className="flex flex-col gap-1 text-sm">
          <h2 id="order-note" className="text-2xl font-semibold">
            {t('note')}
          </h2>
          <p className="break-words whitespace-pre-line">{order.customerNote}</p>
        </section>
      )}
      {order.delivery !== null && (
        <section aria-labelledby="order-delivery" className="flex flex-col gap-1 text-sm">
          <h2 id="order-delivery" className="text-2xl font-semibold">
            {t('delivery')}
          </h2>
          <p>{order.delivery.name}</p>
          <p className="text-muted-foreground">{order.delivery.shortAddress}</p>
        </section>
      )}
      <section aria-labelledby="order-history" className="flex flex-col gap-2 text-sm">
        <h2 id="order-history" className="text-2xl font-semibold">
          {t('history')}
        </h2>
        <ol className="flex flex-col divide-y border-y">
          {order.timeline.map((entry) => (
            <li key={`${entry.status}-${entry.at}`} className="flex justify-between gap-4 py-2">
              <span>{t(`status.${entry.status}`)}</span>
              <time dateTime={entry.at} className="tabular-nums text-muted-foreground">
                {time(entry.at)}
              </time>
            </li>
          ))}
        </ol>
      </section>
      <QuestionsLine links={contactLinks} about={{ order: order.number }} />
    </div>
  );
}

/** The card providers switched on now; none when the API cannot say. */
async function cardProviders() {
  const client = await getApiClient();
  const options = await load(checkoutOptionsSchema, () => client.GET('/store/checkout/options'));
  return options.ok ? options.data.cardProviders : [];
}
