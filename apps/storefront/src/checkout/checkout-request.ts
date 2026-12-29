import {
  cardPaymentProviderSchema,
  checkoutRequestSchema,
  localeSchema,
  MAX_CUSTOMER_NOTE_LENGTH,
  moneySchema,
  withoutInvisible,
} from '@shop/contracts';
import type { CheckoutRequest } from '@shop/contracts';
import { z } from 'zod';

import type { AppliedDiscount } from './applied-discount';

/**
 * The checkout form as a request. The server action sends it; the browser reads it only when the
 * action's answer is lost, to say later what may have been ordered (#771). Both must read the same.
 */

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

export function readCheckout(form: FormData) {
  const locale = formLocaleSchema.parse(form.get('locale'));
  const choice = paymentChoiceSchema.safeParse(form.get('payment'));
  const paternalName = text(form, 'paternalName');
  // Forms send line breaks as two characters, and the field counts them as one.
  const note = withoutInvisible(text(form, 'customerNote')).replaceAll('\r\n', '\n').trim();
  const request = checkoutRequestSchema.safeParse({
    paymentMethod: choice.success ? choice.data.method : undefined,
    customer: {
      lastName: text(form, 'lastName'),
      firstName: text(form, 'firstName'),
      ...(paternalName === '' ? {} : { paternalName }),
      email: text(form, 'email'),
      phone: text(form, 'phone'),
    },
    ...(note === '' ? {} : { customerNote: note }),
    locale,
    delivery: { pickupPointId: text(form, 'pickupPointId') },
    // The code applied on the page (#330); the API checks every rule again.
    ...(text(form, 'discountCode') === '' ? {} : { discountCode: text(form, 'discountCode') }),
    expectedTotal: { amount: Number(form.get('expectedAmount')), currency: text(form, 'currency') },
  });
  const values: Readonly<Record<string, string>> = {
    ...Object.fromEntries(CONTACT_FIELDS.map((name) => [name, text(form, name).slice(0, 254)])),
    customerNote: note.slice(0, 2 * MAX_CUSTOMER_NOTE_LENGTH),
  };
  return { locale, choice, request, values, discount: sentDiscount(form) };
}

/** The latest are enough: a form that got no answer so often is not sent much more. */
const MAX_UNANSWERED = 5;
export const unansweredSchema = z.array(checkoutRequestSchema).max(MAX_UNANSWERED).catch([]);

/** With one more request nobody answered. The same one again takes no other's place. */
export function withUnanswered(
  tries: readonly CheckoutRequest[],
  request: CheckoutRequest,
): CheckoutRequest[] {
  const same = JSON.stringify(request);
  return [...tries.filter((body) => JSON.stringify(body) !== same), request].slice(-MAX_UNANSWERED);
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
