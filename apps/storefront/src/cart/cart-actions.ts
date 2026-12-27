'use server';

import {
  addCartItemRequestSchema,
  addCartSampleRequestSchema,
  CART_TOKEN_HEADER,
  cartItemParamsSchema,
  cartSchema,
  secretTokenSchema,
  updateCartItemRequestSchema,
} from '@shop/contracts';
import type { Cart } from '@shop/contracts';
import type { ApiClient } from '@shop/api-client';
import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { load } from '@shop/next-session/api-result';
import { getSessionToken } from '@shop/next-session/session';

import { countStep } from '../analytics/count-step';
import { getApiClient } from '../api-client';
import { parseLength } from '../product/length';
import { cartCookies } from './cart-cookie';
import { getCartToken } from './cart-token';

/**
 * What a cart form shows after its action ran (ADR 0028): `done`, or `error` with the API's
 * code, translated by the page. `at` tells two results apart, and the newest of a line's forms.
 */
export type CartActionState =
  | { readonly result: 'idle' }
  | { readonly result: 'done'; readonly at: number }
  | { readonly result: 'error'; readonly code: string; readonly at: number };

interface CartHeader {
  [CART_TOKEN_HEADER]?: string;
}
type CartCall = (
  client: ApiClient,
  header: CartHeader,
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

/**
 * Adds to the cart from the product page (#312, decision 3): one piece, or the length in the form's
 * `length` field for fabric ("1,3" = 13 steps of 10 cm, ADR 0032). The field is read here, not in
 * the browser, so it works before the page's scripts load; a length that cannot be read is refused
 * as `invalid_length`, never rounded (#374, decision 1). The API checks the fabric's own minimum,
 * step and limit.
 */
export async function addToCart(
  _previous: CartActionState,
  form: FormData,
): Promise<CartActionState> {
  const lengthField = form.get('length');
  const quantity = typeof lengthField === 'string' ? parseLength(lengthField) : 1;
  if (quantity === null) return failed('invalid_length');
  const body = addCartItemRequestSchema.safeParse({
    variantId: form.get('variantId'),
    quantity,
  });
  if (!body.success) return failed('validation_error');
  return addedToCart((client, header) =>
    client.POST('/store/cart/items', { params: { header }, body: body.data }),
  );
}

/** Adds one sample of a fabric's colour (ADR 0034); one already in the cart stays one. */
export async function addSample(
  _previous: CartActionState,
  form: FormData,
): Promise<CartActionState> {
  const body = addCartSampleRequestSchema.safeParse({ variantId: form.get('variantId') });
  if (!body.success) return failed('validation_error');
  return addedToCart((client, header) =>
    client.POST('/store/cart/samples', { params: { header }, body: body.data }),
  );
}

/**
 * Sets a line's quantity: the cart page's − and + buttons, and "Змінити на …" for fabric. Pieces or
 * 10 cm steps (ADR 0032): the API checks each variant's own minimum, step and limit.
 *
 * `not_found` is an item off sale, or a line removed in another tab. The page then renders the cart
 * as it is: the first stays and says so, the second goes (#430 P13).
 */
export async function changeQuantity(
  _previous: CartActionState,
  form: FormData,
): Promise<CartActionState> {
  const path = cartItemParamsSchema.safeParse({ variantId: form.get('variantId') });
  const body = updateCartItemRequestSchema.safeParse({ quantity: Number(form.get('quantity')) });
  if (!path.success || !body.success) return failed('validation_error');
  const changed = await changeCart((client, header) =>
    client.PATCH('/store/cart/items/{variantId}', {
      params: { path: path.data, header },
      body: body.data,
    }),
  );
  if (isNotFound(changed)) refresh();
  return changed;
}

/**
 * Removes a line: the variant's own, or with `kind=sample` its sample's. One already removed in
 * another tab is what the customer asked for; only the page has to catch up (#430 P13).
 */
export async function removeFromCart(
  _previous: CartActionState,
  form: FormData,
): Promise<CartActionState> {
  const path = cartItemParamsSchema.safeParse({ variantId: form.get('variantId') });
  if (!path.success) return failed('validation_error');
  const sample = form.get('kind') === 'sample';
  const removed = await changeCart((client, header) => {
    const params = { path: path.data, header };
    return sample
      ? client.DELETE('/store/cart/samples/{variantId}', { params })
      : client.DELETE('/store/cart/items/{variantId}', { params });
  });
  if (!isNotFound(removed)) return removed;
  refresh();
  return { result: 'done', at: Date.now() };
}

async function addedToCart(call: CartCall): Promise<CartActionState> {
  const state = await changeCart(call);
  if (state.result === 'done') await countStep('cart');
  return state;
}

function isNotFound(state: CartActionState): boolean {
  return state.result === 'error' && state.code === 'not_found';
}

/**
 * Sends one change with the guest cart's token, then keeps the cart's cookies: the token the API
 * returned for a new cart (a cookie pointing at a cart the API no longer knows is replaced this
 * way), else the current one, renewed for another 30 days; and the item count for the header.
 * A signed-in customer's cart follows the session, so only the count is written. Setting a
 * cookie also makes Next.js render the page again with fresh data (the cart page's totals).
 */
async function changeCart(call: CartCall): Promise<CartActionState> {
  const token = await getCartToken();
  const client = await getApiClient();
  const header: CartHeader = token === undefined ? {} : { [CART_TOKEN_HEADER]: token };
  const loaded = await load(cartSchema, () => call(client, header));
  if (!loaded.ok) return failed(loaded.error.code);
  const kept = await tokenToKeep(token, loaded.data);
  if (kept === null) return failed('unknown_error');
  const jar = await cookies();
  for (const { name, value, options } of cartCookies(kept, loaded.data)) {
    jar.set(name, value, options);
  }
  return { result: 'done', at: Date.now() };
}

/**
 * The guest token to keep: a new cart's, else the current one for a guest; `undefined` for a
 * signed-in customer (read after the call: a session the API refused leaves us a guest). `null`
 * when the API returned a token in an unexpected format, which is never stored.
 */
async function tokenToKeep(
  current: string | undefined,
  cart: Cart,
): Promise<string | undefined | null> {
  if (cart.cartToken !== undefined) {
    return secretTokenSchema.safeParse(cart.cartToken).success ? cart.cartToken : null;
  }
  if ((await getSessionToken()) !== undefined) return undefined;
  return current;
}

function failed(code: string): CartActionState {
  return { result: 'error', code, at: Date.now() };
}
