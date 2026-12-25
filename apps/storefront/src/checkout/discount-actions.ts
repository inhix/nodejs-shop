'use server';

import {
  CART_TOKEN_HEADER,
  discountCheckRequestSchema,
  discountCheckSchema,
  discountCodeTextSchema,
  moneySchema,
} from '@shop/contracts';
import type { DiscountCheck, Money } from '@shop/contracts';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { toApiError } from '@shop/next-session/api-error';
import { getCartToken } from '../cart/cart-token';

/**
 * What the discount field shows after "Застосувати" (#330): the code's amounts, or why it does
 * not apply. `at` tells results apart, and which is newer than a refusal at checkout.
 */
export interface DiscountState {
  readonly at: number;
  readonly applied?: DiscountCheck;
  /** With an error: the code as typed, to refill the field (React resets a form after its action). */
  readonly refusedCode?: string;
  /** `discount_code_invalid`, `discount_code_minimum`, …, `rate_limited`, … */
  readonly error?: string;
  /** With `discount_code_minimum`: the order total the code needs. */
  readonly minOrder?: Money;
}

const minimumSchema = z.object({ code: z.literal('discount_code_minimum'), minOrder: moneySchema });

/**
 * Checks a code against the caller's cart (#330): `POST /store/discount-codes/check` with the
 * guest cart token, and the email and phone when the form already has them, so "once per
 * customer" is checked now as well. Checkout checks every rule again when the order is placed.
 */
export async function applyDiscount(
  _previous: DiscountState,
  form: FormData,
): Promise<DiscountState> {
  const at = Date.now();
  const refusedCode = text(form, 'code').slice(0, 32);
  const code = discountCodeTextSchema.safeParse(form.get('code'));
  if (!code.success) return { at, refusedCode, error: 'discount_code_invalid' };
  // A contact that does not pass the contract is left out, not an error here: the checkout
  // form reports it by its field.
  const email = z.email().safeParse(text(form, 'email'));
  const phone = text(form, 'phone');
  const body = discountCheckRequestSchema.safeParse({
    code: code.data,
    ...(email.success ? { email: email.data } : {}),
    ...(phone === '' ? {} : { phone }),
  });
  if (!body.success) return { at, refusedCode, error: 'discount_code_invalid' };
  const cartToken = await getCartToken();
  const client = await getApiClient();
  try {
    const { data, error, response } = await client.POST('/store/discount-codes/check', {
      params: { header: cartToken === undefined ? {} : { [CART_TOKEN_HEADER]: cartToken } },
      body: body.data,
    });
    if (response.ok) {
      const applied = discountCheckSchema.safeParse(data);
      return applied.success
        ? { at, applied: applied.data }
        : { at, refusedCode, error: 'unknown_error' };
    }
    const minimum = minimumSchema.safeParse(error);
    if (minimum.success) {
      return { at, refusedCode, error: minimum.data.code, minOrder: minimum.data.minOrder };
    }
    return { at, refusedCode, error: toApiError(error, response).code };
  } catch (thrown) {
    return { at, refusedCode, error: toApiError(thrown).code };
  }
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}
