'use server';

import {
  CART_TOKEN_HEADER,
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
 * guest cart token. Never with the email or phone typed: they could be anyone's (#423 M2), so a
 * guest hears "already used" when the order is placed, where checkout checks every rule again.
 */
export async function applyDiscount(
  _previous: DiscountState,
  form: FormData,
): Promise<DiscountState> {
  const at = Date.now();
  const refusedCode = text(form, 'code').slice(0, 32);
  const code = discountCodeTextSchema.safeParse(form.get('code'));
  if (!code.success) return { at, refusedCode, error: 'discount_code_invalid' };
  const cartToken = await getCartToken();
  const client = await getApiClient();
  try {
    const { data, error, response } = await client.POST('/store/discount-codes/check', {
      params: { header: cartToken === undefined ? {} : { [CART_TOKEN_HEADER]: cartToken } },
      body: { code: code.data },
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
