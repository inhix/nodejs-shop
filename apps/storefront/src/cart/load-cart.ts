import 'server-only';
import { CART_TOKEN_HEADER, cartSchema } from '@shop/contracts';
import type { Cart, Locale } from '@shop/contracts';

import { getApiClient } from '../api-client';
import { load } from '../api-error/api-result';
import type { Loaded } from '../api-error/api-result';
import { getSessionToken } from '../session/session';
import { getCartToken } from './cart-token';

const EMPTY: Cart = { lines: [], subtotal: { amount: 0, currency: 'UAH' } };

/**
 * The visitor's cart with current prices, names in `locale`. A guest without a cart token has
 * none yet: that is answered here, without asking the API.
 */
export async function getCart(locale: Locale): Promise<Loaded<Cart>> {
  const token = await getCartToken();
  if (token === undefined && (await getSessionToken()) === undefined) {
    return { ok: true, data: EMPTY };
  }
  const client = await getApiClient();
  const header = token === undefined ? {} : { [CART_TOKEN_HEADER]: token };
  return load(cartSchema, () =>
    client.GET('/store/cart', { params: { query: { locale }, header } }),
  );
}
