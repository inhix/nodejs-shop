'use server';

import {
  CART_TOKEN_HEADER,
  cartSchema,
  shopLocaleSchema,
  ORDER_TOKEN_HEADER,
  orderSchema,
  secretTokenSchema,
} from '@shop/contracts';
import type { Cart } from '@shop/contracts';
import type { ApiClient } from '@shop/api-client';
import type { ApiError } from '@shop/next-session/api-error';
import { cookies } from 'next/headers';
import { z } from 'zod';

import { countStep } from '../analytics/count-step';
import { getApiClient } from '../api-client';
import { load } from '@shop/next-session/api-result';
import { cartCookies } from '../cart/cart-cookie';
import { getCartToken } from '../cart/cart-token';
import { nothingAddedCode, skippedQuery } from '../cart/reorder';
import { redirect } from '../i18n/navigation';
import { getSessionToken } from '@shop/next-session/session';
import { getOrder, orderTokenFromCookie } from './order-access';
import { ORDERS_COOKIE, rememberOrder } from './order-cookie';
import type { OrderLinkResult } from './order-link';

/** What an order page form shows after its action (#334). Codes only; the page translates. */
export interface OrderActionState {
  readonly at: number;
  /** The cancel form's first step: ask before cancelling (decision 3). */
  readonly confirmCancel?: boolean;
  readonly error?: string;
}

const formLocaleSchema = shopLocaleSchema.catch('uk');
const orderIdSchema = z.uuid();

/**
 * The email's link to a guest order (`/orders/{id}#token=…`, ADR 0023): the page hands over the
 * token it read from the address. It is kept in `__Host-orders` (ADR 0028) only if the API opens
 * the order with it, so a mistyped link stores nothing. Only a 404 says the link is wrong; any
 * other failure says nothing about it (#430 P7).
 */
export async function openOrderFromLink(
  orderId: unknown,
  token: unknown,
): Promise<OrderLinkResult> {
  const id = orderIdSchema.safeParse(orderId);
  const secret = secretTokenSchema.safeParse(token);
  if (!id.success || !secret.success) return 'refused';
  const client = await getApiClient();
  const order = await load(orderSchema, () =>
    client.GET('/store/orders/{id}', {
      params: { path: { id: id.data }, header: { [ORDER_TOKEN_HEADER]: secret.data } },
    }),
  );
  if (!order.ok) return order.error.status === 404 ? 'refused' : 'unavailable';
  const jar = await cookies();
  const write = rememberOrder(jar.get(ORDERS_COOKIE)?.value, {
    orderId: id.data,
    token: secret.data,
  });
  jar.set(write.name, write.value, write.options);
  return 'opened';
}

/**
 * "Скасувати замовлення" (#334, decision 3): the first press only asks; the second, with
 * `step=confirm`, cancels, and `step=back` ("Ні") takes the question away. All are plain form
 * posts, so it works without JavaScript.
 */
export async function cancelOrder(
  _previous: OrderActionState,
  form: FormData,
): Promise<OrderActionState> {
  const step = form.get('step');
  if (step === 'back') return { at: Date.now() };
  if (step !== 'confirm') return { at: Date.now(), confirmCancel: true };
  return changeOrder(form, (client, id, header) =>
    client.POST('/store/orders/{id}/cancel', { params: { path: { id }, header } }),
  );
}

/** "Оплатити при отриманні" (#334, decision 4): a card order waiting for payment becomes COD. */
export async function switchToCod(
  _previous: OrderActionState,
  form: FormData,
): Promise<OrderActionState> {
  return changeOrder(form, (client, id, header) =>
    client.POST('/store/orders/{id}/switch-to-cod', { params: { path: { id }, header } }),
  );
}

interface OrderHeader {
  [ORDER_TOKEN_HEADER]?: string;
}
type OrderCall = (
  client: ApiClient,
  id: string,
  header: OrderHeader,
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

/**
 * Changes the caller's order. The API takes the session and the guest token together (an order
 * placed as a guest before signing in is only reachable by its token), so the token this
 * browser kept is always sent. On success, the order page again, with the order as it is now.
 */
async function changeOrder(form: FormData, call: OrderCall): Promise<OrderActionState> {
  const id = orderIdSchema.safeParse(form.get('orderId'));
  if (!id.success) return { at: Date.now(), error: 'not_found' };
  const token = await orderTokenFromCookie(id.data);
  const client = await getApiClient();
  const answer = await load(orderSchema, () =>
    call(client, id.data, token === undefined ? {} : { [ORDER_TOKEN_HEADER]: token }),
  );
  if (!answer.ok) return { at: Date.now(), error: answer.error.code };
  return redirect({
    href: `/orders/${id.data}`,
    locale: formLocaleSchema.parse(form.get('locale')),
  });
}

/**
 * "Купити знову" (#334, decision 5; Phase 3 R1): the order's items back into the cart at
 * today's prices, one add per line, then the cart. A line that could not be added is skipped, and
 * the cart says how many were and why; when none was added, the order page says why.
 */
export async function buyAgain(
  _previous: OrderActionState,
  form: FormData,
): Promise<OrderActionState> {
  const id = orderIdSchema.safeParse(form.get('orderId'));
  const locale = formLocaleSchema.parse(form.get('locale'));
  if (!id.success) return { at: Date.now(), error: 'not_found' };
  const order = await getOrder(id.data, locale);
  if (order === null) return { at: Date.now(), error: 'not_found' };
  if (!order.ok) return { at: Date.now(), error: order.error.code };

  const client = await getApiClient();
  let token = await getCartToken();
  let cart: Cart | undefined;
  const skipped: ApiError[] = [];
  for (const item of order.data.items) {
    const params = { header: token === undefined ? {} : { [CART_TOKEN_HEADER]: token } };
    const { kind, variantId, quantity } = item;
    // A sample comes back as a sample, never as 10 cm of the fabric (ADR 0034).
    const added = await load(cartSchema, () =>
      kind === 'sample'
        ? client.POST('/store/cart/samples', { params, body: { variantId } })
        : client.POST('/store/cart/items', { params, body: { variantId, quantity } }),
    );
    if (!added.ok) {
      skipped.push(added.error);
      continue;
    }
    if (added.data.cartToken !== undefined) {
      // The first add made a guest cart: the next lines go into the same one.
      if (!secretTokenSchema.safeParse(added.data.cartToken).success) {
        return { at: Date.now(), error: 'unknown_error' };
      }
      token = added.data.cartToken;
    }
    cart = added.data;
  }
  if (cart === undefined) return { at: Date.now(), error: nothingAddedCode(skipped) };

  // A signed-in customer's cart follows the session: only the item count is written.
  const guestToken = (await getSessionToken()) === undefined ? token : undefined;
  const jar = await cookies();
  for (const write of cartCookies(guestToken, cart))
    jar.set(write.name, write.value, write.options);
  await countStep('cart');
  return redirect({
    href: { pathname: '/cart', query: { from: 'reorder', ...skippedQuery(skipped) } },
    locale,
  });
}
