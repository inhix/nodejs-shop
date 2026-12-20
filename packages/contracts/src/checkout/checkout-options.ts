import { z } from 'zod';

import { cardPaymentProviderSchema } from '../payments/payments.js';

/**
 * What the storefront may offer at checkout (#310): `GET /store/checkout/options`. The same for
 * every caller; per-customer limits (a COD block, the COD limit per phone) still answer at
 * checkout itself. In its own file because the payments contracts import `checkout.ts`.
 */
export const checkoutOptionsSchema = z
  .object({
    cardProviders: z.array(cardPaymentProviderSchema).meta({
      description:
        'The card providers a customer can pay with now, in the shop’s order of preference. Empty: card payments are off, and checkout refuses `paymentMethod: card`.',
    }),
    cashOnDelivery: z.boolean().meta({
      description:
        'Whether cash on delivery is offered. Checkout may still refuse it for a phone or account (`cod_blocked`, `cod_limit`) or a parcel locker.',
    }),
  })
  .meta({ id: 'CheckoutOptions' });

export type CheckoutOptions = z.infer<typeof checkoutOptionsSchema>;
