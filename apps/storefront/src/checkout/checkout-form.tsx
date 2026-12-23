'use client';

import type { CheckoutOptions, Money } from '@shop/contracts';
import { Alert, AlertDescription, Button, formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { AuthField } from '../account/auth-field';
import { Link, useRouter } from '../i18n/navigation';
import { appliedDiscount } from './applied-discount';
import { checkoutError, checkoutFieldError } from './checkout-errors';
import { applyDiscount } from './discount-actions';
import type { AwaitingPayment } from './order-access';
import { DiscountBox } from './discount-box';
import { DeliveryPicker } from './delivery-picker';
import { placeOrder } from './order-actions';
import { PaymentChoice } from './payment-choice';
import type { CodBlock } from './payment-choice';
import { ProviderForm } from './provider-form';

export interface CheckoutPrefill {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email?: string;
  /** From "Особисті дані", if the customer saved them (#400). */
  readonly paternalName?: string;
  readonly phone?: string;
}

interface CheckoutFormProps {
  /**
   * The cart is empty or has lines that cannot be ordered: back to the cart. Also the case right
   * after placing an order, when a LiqPay form must still be posted from this component.
   */
  blocked: boolean;
  /** With `blocked`: the order to go back to instead of the cart (Back from the bank, #334). */
  awaitingPayment?: AwaitingPayment | null;
  prefill: CheckoutPrefill;
  options: CheckoutOptions;
  /** The cart holds samples alone: they are paid by card only (ADR 0034). */
  samplesOnly: boolean;
  /** The total the customer is shown: checkout refuses another (`price_changed`, #245). */
  expected: Money;
  /** This attempt's `Idempotency-Key`, made by the server for the page. */
  initialKey: string;
  /** The cart's lines and subtotal, rendered on the server (#330: the discount goes below). */
  summary: ReactNode;
}

/**
 * The checkout (#326, #328): contacts, the Nova Poshta pickup point, the payment choice and
 * "Підтвердити замовлення". The names go on the waybill, which the recipient's ID must match.
 */
export function CheckoutForm({
  blocked,
  awaitingPayment = null,
  prefill,
  options,
  samplesOnly,
  expected,
  initialKey,
  summary,
}: CheckoutFormProps) {
  const t = useTranslations('Checkout');
  const locale = useLocale();
  const [state, action, pending] = useActionState(placeOrder, { at: 0, key: initialKey });
  const form = useRef<HTMLFormElement>(null);
  const fieldErrorCount = Object.keys(state.fieldErrors ?? {}).length;
  // After a refusal by field, the button is far below the fields: take the customer to the
  // first one marked, or to the first error message when no input is (payment, point).
  useEffect(() => {
    if (state.at === 0 || fieldErrorCount === 0) return;
    const target =
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      form.current?.querySelector<HTMLElement>('.text-destructive');
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [state.at, fieldErrorCount]);
  const [discountCheck, checkDiscount, checkingDiscount] = useActionState(applyDiscount, {
    at: 0,
  });
  const [discountRemovedAt, setDiscountRemovedAt] = useState(0);
  const discount = appliedDiscount(discountCheck, discountRemovedAt, state);
  // What the customer is shown, and what checkout must find (#245): with the discount, if any.
  const toPay = discount?.total ?? expected;
  const [locker, setLocker] = useState(false);
  const [payment, setPayment] = useState('');
  const codBlocked: CodBlock | null = samplesOnly ? 'samples' : locker ? 'locker' : null;
  // Cash on delivery cannot go to a locker: a choice made before picking one is dropped.
  const chosenPayment = codBlocked !== null && payment === 'cod' ? '' : payment;

  const field = (name: string) => {
    const code = state.fieldErrors?.[name];
    return code === undefined ? undefined : t(`fieldErrors.${checkoutFieldError(name, code)}`);
  };
  const value = (name: 'lastName' | 'firstName' | 'paternalName' | 'email' | 'phone') =>
    state.values?.[name] ?? prefill[name];
  const refusal = state.formError === undefined ? undefined : checkoutError(state.formError);
  const refusalText =
    refusal === undefined
      ? undefined
      : t(`errors.${refusal.key}`, {
          total: state.newTotal === undefined ? '' : formatMoney(state.newTotal, locale),
          amount: '',
        });
  // The discount field shows its check's refusal, or a refusal of the code at checkout.
  const discountRefusal =
    refusal?.place === 'discount' && state.at > discountCheck.at ? refusalText : undefined;
  const checkRefusal =
    discountCheck.error === undefined
      ? undefined
      : t(`errors.${checkoutError(discountCheck.error).key}`, {
          total: '',
          amount:
            discountCheck.minOrder === undefined ? '' : formatMoney(discountCheck.minOrder, locale),
        });

  if (state.providerForm !== undefined) {
    return <ProviderForm action={state.providerForm.action} fields={state.providerForm.fields} />;
  }
  if (blocked) {
    return awaitingPayment === null ? <BackToCart /> : <BackToOrder order={awaitingPayment} />;
  }
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem] lg:gap-12">
      <form ref={form} action={action} className="flex flex-col gap-10" noValidate>
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="expectedAmount" value={toPay.amount} />
        <input type="hidden" name="currency" value={toPay.currency} />
        <input type="hidden" name="discountCode" value={discount?.code ?? ''} />
        <section aria-labelledby="checkout-contacts" className="flex flex-col gap-4">
          <h2 id="checkout-contacts" className="text-2xl font-semibold">
            {t('contacts')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('namesHint')}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <AuthField
              name="lastName"
              autoComplete="family-name"
              required
              label={t('lastName')}
              defaultValue={value('lastName')}
              error={field('lastName')}
            />
            <AuthField
              name="firstName"
              autoComplete="given-name"
              required
              label={t('firstName')}
              defaultValue={value('firstName')}
              error={field('firstName')}
            />
            <AuthField
              name="paternalName"
              autoComplete="additional-name"
              label={t('paternalName')}
              defaultValue={value('paternalName')}
              error={field('paternalName')}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <AuthField
              name="email"
              type="email"
              autoComplete="email"
              required
              label={t('email')}
              defaultValue={value('email')}
              error={field('email')}
            />
            <AuthField
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              required
              label={t('phone')}
              placeholder="+380 67 123 45 67"
              defaultValue={value('phone')}
              error={field('phone')}
            />
          </div>
        </section>
        <section aria-labelledby="checkout-delivery" className="flex flex-col gap-4">
          <h2 id="checkout-delivery" className="text-2xl font-semibold">
            {t('delivery')}
          </h2>
          <noscript>
            <p className="text-sm text-destructive">{t('needsScript')}</p>
          </noscript>
          <DeliveryPicker
            error={
              field('pickupPointId') ?? (refusal?.place === 'delivery' ? refusalText : undefined)
            }
            onPointChange={(point) => {
              setLocker(point?.kind === 'locker');
            }}
          />
        </section>
        <PaymentChoice
          providers={options.cardProviders}
          cashOnDelivery={options.cashOnDelivery}
          codBlocked={codBlocked}
          value={chosenPayment}
          onChange={setPayment}
          error={field('payment')}
        />
        <div className="flex flex-col items-start gap-2">
          {fieldErrorCount > 0 && refusal === undefined && (
            <Alert variant="destructive" role="alert" className="w-full">
              <AlertDescription>{t('fixFields')}</AlertDescription>
            </Alert>
          )}
          {refusal?.place === 'form' && (
            <Alert variant="destructive" role="alert" className="w-full">
              <AlertDescription className="flex flex-col items-start gap-1">
                {refusalText}
                {(refusal.key === 'cartChanged' || refusal.key === 'tooManySamples') && (
                  <Link href="/cart" className="font-medium underline underline-offset-4">
                    {t('toCart')}
                  </Link>
                )}
              </AlertDescription>
            </Alert>
          )}
          <Button
            type="submit"
            disabled={pending}
            className="h-12 px-8 text-[0.9375rem] max-md:w-full"
          >
            {pending ? t('placing') : t('placeOrder')}
          </Button>
          {/* The offer's page and link come with the legal pages (#307, 5i). */}
          <p className="text-sm text-muted-foreground">
            {t.rich('offer', {
              link: (chunks) => (
                <Link href="/offer" className="underline underline-offset-4">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </div>
      </form>
      {/* Cream, as E1 keeps for panels without fabric (#361, decision 6). */}
      <aside className="flex flex-col gap-4 self-start bg-muted p-6">
        {summary}
        <DiscountBox
          appliedCode={discount?.code ?? null}
          error={discountRefusal ?? (discount === null ? checkRefusal : undefined)}
          pending={checkingDiscount}
          onCheck={(data) => {
            // "Once per customer" (#293) is checked now if the contacts are filled in.
            const fields = form.current?.elements;
            const email = fields?.namedItem('email');
            const phone = fields?.namedItem('phone');
            data.set('email', email instanceof HTMLInputElement ? email.value : '');
            data.set('phone', phone instanceof HTMLInputElement ? phone.value : '');
            checkDiscount(data);
          }}
          onRemove={() => {
            setDiscountRemovedAt(Date.now());
          }}
        />
        {discount !== null && (
          <div className="flex justify-between gap-4 text-sm">
            <span>{t('discount.line')}</span>
            <span className="tabular-nums">
              −
              {formatMoney(
                { amount: expected.amount - discount.total.amount, currency: expected.currency },
                locale,
              )}
            </span>
          </div>
        )}
        <div className="flex justify-between gap-4 border-t border-foreground pt-3 text-lg font-bold">
          <span>{t('toPay')}</span>
          <span className="tabular-nums">{formatMoney(toPay, locale)}</span>
        </div>
        <p className="text-sm text-muted-foreground">{t('deliveryNote')}</p>
      </aside>
    </div>
  );
}

/**
 * Back from the bank's page with the order still unpaid: to that order, where it can be paid,
 * paid on delivery or cancelled; a link without scripts.
 */
function BackToOrder({ order }: { order: AwaitingPayment }) {
  const t = useTranslations('Checkout');
  const router = useRouter();
  useEffect(() => {
    router.replace(`/orders/${order.id}`);
  }, [router, order.id]);
  return (
    <p className="text-sm">
      {t('awaitingPayment', { number: order.number })}{' '}
      <Link href={`/orders/${order.id}`} className="font-medium underline underline-offset-4">
        {t('openOrder')}
      </Link>
    </p>
  );
}

/** An empty or unready cart: to the cart, with a note there; a link without scripts. */
function BackToCart() {
  const t = useTranslations('Cart');
  const router = useRouter();
  useEffect(() => {
    router.replace({ pathname: '/cart', query: { from: 'checkout' } });
  }, [router]);
  return (
    <p className="text-sm">
      {t('backFromCheckout')}{' '}
      <Link
        href={{ pathname: '/cart', query: { from: 'checkout' } }}
        className="font-medium underline underline-offset-4"
      >
        {t('title')}
      </Link>
    </p>
  );
}
