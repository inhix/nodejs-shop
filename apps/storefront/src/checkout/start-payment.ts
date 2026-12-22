import 'server-only';
import { randomUUID } from 'node:crypto';

import { IDEMPOTENCY_KEY_HEADER, ORDER_TOKEN_HEADER, paymentAttemptSchema } from '@shop/contracts';
import type { CardPaymentProvider, PaymentAction } from '@shop/contracts';

import { getApiClient } from '../api-client';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';

/**
 * Starts a card payment for an order (#328): a new attempt with the chosen provider, under a new
 * `Idempotency-Key` (a retry after a failure needs a new one). The answer says how to reach the
 * provider's page; the payment's outcome comes only from the provider, never from this.
 */
export async function startPayment(
  orderId: string,
  provider: CardPaymentProvider,
  orderToken: string | undefined,
): Promise<{ ok: true; action: PaymentAction } | { ok: false; error: ApiError }> {
  const client = await getApiClient();
  const header = {
    [IDEMPOTENCY_KEY_HEADER]: randomUUID(),
    ...(orderToken === undefined ? {} : { [ORDER_TOKEN_HEADER]: orderToken }),
  };
  const attempt = await load(paymentAttemptSchema, () =>
    client.POST('/store/orders/{id}/payments', {
      params: { path: { id: orderId }, header },
      body: { provider },
    }),
  );
  return attempt.ok ? { ok: true, action: attempt.data.action } : attempt;
}
