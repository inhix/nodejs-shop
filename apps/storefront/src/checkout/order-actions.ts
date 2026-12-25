'use server';

import { randomUUID } from 'node:crypto';

import {
  CART_TOKEN_HEADER,
  cardPaymentProviderSchema,
  checkoutRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyKeySchema,
  localeSchema,
  moneySchema,
  placedOrderSchema,
} from '@shop/contracts';
import type { CardPaymentProvider, Money } from '@shop/contracts';
import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect as redirectTo } from 'next/navigation';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import type { ApiError } from '@shop/next-session/api-error';
import { toApiError, UNKNOWN_ERROR_CODE } from '@shop/next-session/api-error';
import { cartCookies } from '../cart/cart-cookie';
import { getCartToken } from '../cart/cart-token';
import { redirect } from '../i18n/navigation';
import { discountAfterRefusal } from './applied-discount';
import type { AppliedDiscount, OrderDiscount } from './applied-discount';
import { ORDERS_COOKIE, rememberOrder } from './order-cookie';
import { orderTokenFromCookie } from './order-access';
import { startPayment } from './start-payment';

/**
 * What the checkout and the order page's "Оплатити" show after a refusal (#328). Codes only, the
 * page translates them. `key` is the `Idempotency-Key` for the next try: a new one after any
 * refusal, so a corrected form is a new attempt, while a double click repeats the same one. So
 * does a try after a lost answer: the API then answers with the order it may have placed.
 */
export interface OrderFormState {
  readonly at: number;
  readonly key: string;
  readonly formError?: string;
  /** Field name (`lastName`, `phone`, `pickupPointId`, …) → the contract's or the API's code. */
  readonly fieldErrors?: Readonly<Record<string, string>>;
  /** With `price_changed`: the total now, which the customer must confirm. */
  readonly newTotal?: Money;
  /** What this refusal left of the discount code on the page (#430 P9). */
  readonly discount?: OrderDiscount;
  /** The contacts as sent, to refill the form after a refusal. */
  readonly values?: Readonly<Record<string, string>>;
  /** LiqPay's checkout takes a posted form: the page posts these fields there at once. */
  readonly providerForm?: {
    readonly action: string;
    readonly fields: Readonly<Record<string, string>>;
  };
}

const formLocaleSchema = localeSchema.catch('uk');

/** The contacts sent back to refill the form (React resets a form after its action). */
const CONTACT_FIELDS = ['lastName', 'firstName', 'paternalName', 'email', 'phone'] as const;

/** `cod`, or `card:` and a provider. */
const paymentChoiceSchema = z.union([
  z.literal('cod').transform(() => ({ method: 'cod' as const })),
  z
    .string()
    .regex(/^card:/)
    .transform((value) => value.slice('card:'.length))
    .pipe(cardPaymentProviderSchema)
    .transform((provider) => ({ method: 'card' as const, provider })),
]);

/** `price_changed` carries the total the customer must now confirm (#245). */
const priceChangedSchema = z.object({ code: z.literal('price_changed'), total: moneySchema });

/**
 * Places the order from the cart (#328): `POST /store/checkout` with the page's
 * `Idempotency-Key`, then cash on delivery goes to the order page and a card order to the
 * provider's page. A guest's order token is kept in `__Host-orders` (ADR 0028).
 */
export async function placeOrder(
  previous: OrderFormState,
  form: FormData,
): Promise<OrderFormState> {
  const locale = formLocaleSchema.parse(form.get('locale'));
  const key = idempotencyKeySchema.safeParse(form.get('idempotencyKey'));
  const choice = paymentChoiceSchema.safeParse(form.get('payment'));
  const paternalName = text(form, 'paternalName');
  const request = checkoutRequestSchema.safeParse({
    paymentMethod: choice.success ? choice.data.method : undefined,
    customer: {
      lastName: text(form, 'lastName'),
      firstName: text(form, 'firstName'),
      ...(paternalName === '' ? {} : { paternalName }),
      email: text(form, 'email'),
      phone: text(form, 'phone'),
    },
    locale,
    delivery: { pickupPointId: text(form, 'pickupPointId') },
    // The code applied on the page (#330); the API checks every rule again.
    ...(text(form, 'discountCode') === '' ? {} : { discountCode: text(form, 'discountCode') }),
    expectedTotal: { amount: Number(form.get('expectedAmount')), currency: text(form, 'currency') },
  });
  const values = Object.fromEntries(
    CONTACT_FIELDS.map((name) => [name, text(form, name).slice(0, 254)]),
  );
  const discount = (error?: string, newTotal?: Money) =>
    discountAfterRefusal(sentDiscount(form), previous.discount, error, newTotal);
  if (!key.success || !choice.success || !request.success) {
    const fields = request.success ? {} : fieldErrorsOf(request.error.issues);
    if (!choice.success) fields.payment = 'required';
    return refusal({ fieldErrors: fields, values, discount: discount() });
  }

  const cartToken = await getCartToken();
  const client = await getApiClient();
  const answer = await call(() =>
    client.POST('/store/checkout', {
      params: {
        header: {
          [IDEMPOTENCY_KEY_HEADER]: key.data,
          ...(cartToken === undefined ? {} : { [CART_TOKEN_HEADER]: cartToken }),
        },
      },
      body: request.data,
    }),
  );
  // No answer, or a server error: the order may be placed all the same, so the next try keeps the
  // key and gets that order, with a guest's token (#430 P2).
  if (!('response' in answer)) {
    return { at: Date.now(), key: key.data, formError: answer.code, values, discount: discount() };
  }
  if (answer.response.status >= 500) {
    const { code } = toApiError(answer.error, answer.response);
    return { at: Date.now(), key: key.data, formError: code, values, discount: discount() };
  }
  if (!answer.response.ok) {
    const priceChanged = priceChangedSchema.safeParse(answer.error);
    if (priceChanged.success) {
      // Fresh prices on the page; the customer confirms the new total (#245).
      refresh();
      const newTotal = priceChanged.data.total;
      return refusal({
        formError: 'price_changed',
        newTotal,
        values,
        discount: discount('price_changed', newTotal),
      });
    }
    const error = toApiError(answer.error, answer.response);
    // The page still shows a cart that is gone: ordered in another tab, or out of reach because
    // the session ended (#430 P15). Rendered again, it says which.
    if (error.code === 'cart_empty') refresh();
    return error.fieldErrors !== undefined && error.fieldErrors.length > 0
      ? refusal({
          fieldErrors: fieldErrorsOf(error.fieldErrors),
          values,
          discount: discount(),
        })
      : refusal({ formError: error.code, values, discount: discount(error.code) });
  }
  const placed = placedOrderSchema.safeParse(answer.data);
  // The order exists but its answer broke the contract: never place it again with a new key.
  if (!placed.success) {
    const formError = UNKNOWN_ERROR_CODE;
    return { at: Date.now(), key: previous.key, formError, discount: discount() };
  }

  const jar = await cookies();
  // The API emptied the cart.
  for (const write of cartCookies(undefined, { lines: [] }))
    jar.set(write.name, write.value, write.options);
  const orderToken = placed.data.accessToken;
  if (orderToken !== undefined) {
    const write = rememberOrder(jar.get(ORDERS_COOKIE)?.value, {
      orderId: placed.data.orderId,
      token: orderToken,
    });
    jar.set(write.name, write.value, write.options);
  }
  if (choice.data.method === 'cod') {
    return redirect({ href: `/orders/${placed.data.orderId}`, locale });
  }
  return goToProvider(placed.data.orderId, choice.data.provider, orderToken, locale, key.data);
}

/**
 * "Оплатити" on the order page (#328): a new attempt for a card order still waiting for
 * payment, for its customer (session) or the guest whose browser kept its token.
 */
export async function payOrder(previous: OrderFormState, form: FormData): Promise<OrderFormState> {
  const orderId = z.uuid().safeParse(form.get('orderId'));
  const provider = cardPaymentProviderSchema.safeParse(form.get('provider'));
  if (!orderId.success || !provider.success)
    return refusal({ fieldErrors: { provider: 'required' } });
  // Also for a signed-in customer: an order placed as a guest before signing in is only reachable
  // by its token (#430 P3).
  const token = await orderTokenFromCookie(orderId.data);
  const started = await startPayment(orderId.data, provider.data, token);
  if (!started.ok) return refusal({ formError: started.error.code });
  return toProvider(started.action, previous.key);
}

/** After placing a card order: the provider's page, or the order page if it cannot be reached. */
async function goToProvider(
  orderId: string,
  provider: CardPaymentProvider,
  orderToken: string | undefined,
  locale: z.infer<typeof formLocaleSchema>,
  key: string,
): Promise<OrderFormState> {
  const started = await startPayment(orderId, provider, orderToken);
  if (!started.ok) {
    // The order is placed; paying again is on its page (Q2).
    return redirect({
      href: { pathname: `/orders/${orderId}`, query: { payment: 'failed' } },
      locale,
    });
  }
  return toProvider(started.action, key);
}

function toProvider(
  action:
    | { kind: 'redirect'; url: string }
    | { kind: 'form'; action: string; fields: Record<string, string> },
  key: string,
): OrderFormState {
  if (action.kind === 'redirect') return redirectTo(action.url);
  return { at: Date.now(), key, providerForm: { action: action.action, fields: action.fields } };
}

/** A refusal: a new key for the next try. */
function refusal(details: Omit<OrderFormState, 'at' | 'key'>): OrderFormState {
  return { at: Date.now(), key: randomUUID(), ...details };
}

/**
 * Field errors by the form's names: `customer.lastName` → `lastName`, `delivery.pickupPointId`
 * → `pickupPointId`; the first code per field.
 */
function fieldErrorsOf(
  errors: readonly { path: string | readonly PropertyKey[]; code: string }[],
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const { path, code } of errors) {
    const parts = typeof path === 'string' ? path.split('.') : path.map(String);
    const name = parts.at(-1) ?? 'form';
    const field =
      parts[0] === 'expectedTotal' ? 'form' : name === 'paymentMethod' ? 'payment' : name;
    fields[field] ??= code;
  }
  return fields;
}

/** The discount code the order was sent with, and the total the customer confirmed for it. */
function sentDiscount(form: FormData): AppliedDiscount | undefined {
  const code = text(form, 'discountCode');
  const total = moneySchema.safeParse({
    amount: Number(form.get('expectedAmount')),
    currency: text(form, 'currency'),
  });
  return code !== '' && total.success ? { code, total: total.data } : undefined;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

interface Answer {
  data?: unknown;
  error?: unknown;
  response: Response;
}

async function call(run: () => Promise<Answer>): Promise<Answer | ApiError> {
  try {
    return await run();
  } catch (thrown) {
    return toApiError(thrown);
  }
}
