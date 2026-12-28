import { randomUUID } from 'node:crypto';

import { checkoutOptionsSchema, lastDeliverySchema, userSchema } from '@shop/contracts';
import type { CheckoutOptions, LastDelivery } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';

import { analyticsOn } from '../../../analytics/umami';
import { StepCounter } from '../../../analytics/visit-counter';
import { getApiClient } from '../../../api-client';
import { load } from '@shop/next-session/api-result';
import { getCart } from '../../../cart/load-cart';
import { CheckoutForm } from '../../../checkout/checkout-form';
import type { CheckoutPrefill } from '../../../checkout/checkout-form';
import { checkoutSession } from '../../../checkout/checkout-session';
import { latestAwaitingPayment } from '../../../checkout/order-access';
import { OrderSummary } from '../../../checkout/order-summary';
import { Link } from '../../../i18n/navigation';
import { getSessionToken } from '@shop/next-session/session';
import { SESSION_COOKIE } from '@shop/next-session/session-cookie';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Checkout' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * Checkout, part 1 (#326): contacts, the Nova Poshta pickup point and the summary. Rendered per
 * request: it reads the cart and the session.
 */
export default async function CheckoutPage() {
  const locale = await getLocale();
  const t = await getTranslations('Checkout');
  const cart = await getCart(locale);
  // An empty cart, or one with lines that cannot be ordered, sends the visitor back to the cart
  // (#326, decision 6). Not a server redirect: placing an order empties the cart and writes
  // cookies, and Next.js then renders this page again in the action's answer; a redirect there
  // would unmount the form before LiqPay's posted form can leave (#328). The form decides.
  const blocked =
    cart.ok &&
    (cart.data.lines.length === 0 || cart.data.lines.some((line) => line.status !== 'ok'));
  // Back from the bank's page: the cart is empty, the order waits for payment (#334).
  const awaitingPayment =
    cart.ok && cart.data.lines.length === 0 ? await latestAwaitingPayment(locale) : null;
  // After the cart: loading it is how the page learns that the API no longer takes the session.
  const session = checkoutSession(
    (await cookies()).get(SESSION_COOKIE)?.value,
    await getSessionToken(),
  );
  const signedIn = session === 'active';
  const [prefill, lastDelivery, options] = await Promise.all([
    signedIn ? prefillOf() : {},
    signedIn ? lastDeliveryOf() : null,
    checkoutOptions(),
  ]);
  return (
    <div className="flex flex-col gap-6">
      {cart.ok && !blocked && analyticsOn() && <StepCounter step="checkout" />}
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      {!signedIn && !blocked && (
        <p className="text-sm">
          {t('haveAccount')}{' '}
          <Link
            href={{ pathname: '/login', query: { next: '/checkout' } }}
            className="font-medium underline underline-offset-4"
          >
            {t('signIn')}
          </Link>
        </p>
      )}
      {cart.ok && options !== null ? (
        <CheckoutForm
          blocked={blocked}
          awaitingPayment={awaitingPayment}
          session={session}
          prefill={prefill}
          lastDelivery={lastDelivery}
          options={options}
          samplesOnly={cart.data.lines.every((line) => line.kind === 'sample')}
          // Shipping is paid to the carrier (0); a discount code lowers it on the page (#330).
          expected={cart.data.subtotal}
          initialKey={randomUUID()}
          summary={<OrderSummary cart={cart.data} locale={locale} />}
        />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('cartUnavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** A signed-in customer's name, email and, once saved, patronymic and phone (#400); nothing when the API cannot say. */
async function prefillOf(): Promise<CheckoutPrefill> {
  const client = await getApiClient();
  const me = await load(userSchema, () => client.GET('/me'));
  if (!me.ok) return {};
  const { firstName, lastName, paternalName, email, phone } = me.data;
  return {
    firstName,
    lastName,
    email,
    ...(paternalName !== null && { paternalName }),
    ...(phone !== null && { phone }),
  };
}

/** The branch of the customer's last order (#753); nothing when the API cannot say. */
async function lastDeliveryOf(): Promise<LastDelivery['last']> {
  const client = await getApiClient();
  const answer = await load(lastDeliverySchema, () => client.GET('/me/last-delivery'));
  return answer.ok ? answer.data.last : null;
}

/** What checkout can offer (#310); `null` when the API cannot say. */
async function checkoutOptions(): Promise<CheckoutOptions | null> {
  const client = await getApiClient();
  const options = await load(checkoutOptionsSchema, () => client.GET('/store/checkout/options'));
  return options.ok ? options.data : null;
}
