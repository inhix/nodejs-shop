import { randomUUID } from 'node:crypto';

import { checkoutOptionsSchema, userSchema } from '@shop/contracts';
import type { CheckoutOptions } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { load } from '../../../api-error/api-result';
import { getCart } from '../../../cart/load-cart';
import { CheckoutForm } from '../../../checkout/checkout-form';
import type { CheckoutPrefill } from '../../../checkout/checkout-form';
import { OrderSummary } from '../../../checkout/order-summary';
import { Link } from '../../../i18n/navigation';
import { getSessionToken } from '../../../session/session';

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
  const signedIn = (await getSessionToken()) !== undefined;
  const prefill = signedIn ? await prefillOf() : {};
  const options = await checkoutOptions();
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      {!signedIn && (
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
        <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
          <CheckoutForm
            blocked={blocked}
            prefill={prefill}
            options={options}
            // Shipping is paid to the carrier (0) and discounts come later (#307, 5e-3).
            expected={cart.data.subtotal}
            initialKey={randomUUID()}
          />
          {!blocked && <OrderSummary cart={cart.data} locale={locale} />}
        </div>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('cartUnavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** A signed-in customer's name and email; nothing when the API cannot say. */
async function prefillOf(): Promise<CheckoutPrefill> {
  const client = await getApiClient();
  const me = await load(userSchema, () => client.GET('/me'));
  return me.ok
    ? { firstName: me.data.firstName, lastName: me.data.lastName, email: me.data.email }
    : {};
}

/** What checkout can offer (#310); `null` when the API cannot say. */
async function checkoutOptions(): Promise<CheckoutOptions | null> {
  const client = await getApiClient();
  const options = await load(checkoutOptionsSchema, () => client.GET('/store/checkout/options'));
  return options.ok ? options.data : null;
}
