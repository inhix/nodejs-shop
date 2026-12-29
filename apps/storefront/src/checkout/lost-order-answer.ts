import { answerOr } from '@shop/next-session/lost-answer';

import { discountAfterRefusal } from './applied-discount';
import { readCheckout, withUnanswered } from './checkout-request';
import type { OrderFormState } from './order-actions';

type OrderAction = (previous: OrderFormState, form: FormData) => Promise<OrderFormState>;

/** No answer came to the browser: the request may have arrived, and its work may be done (#771). */
export const CONNECTION_LOST = 'connection_lost';

/** There the action stays as it is, so that the form in the page's HTML works without scripts. */
const onServer = () => typeof window === 'undefined';

/**
 * The answers' own clock is the server's, and this device's may run behind it (#430 P10): one more
 * than the last answer is after it, whatever the time is here.
 */
const after = ({ at, key }: OrderFormState) => ({ at: at + 1, key, formError: CONNECTION_LOST });

/**
 * `placeOrder` that keeps the form when its answer is lost, in place of the error page. The key stays
 * the same and what was sent is remembered, so the next try opens the order if there is one already.
 */
export function keepingCheckout(place: OrderAction): OrderAction {
  if (onServer()) return place;
  return (previous, form) =>
    answerOr(
      () => place(previous, form),
      () => {
        const { choice, request, values, discount } = readCheckout(form);
        const tries = previous.unanswered ?? [];
        return {
          ...after(previous),
          values,
          discount: discountAfterRefusal(discount, previous.discount),
          // A form with a mistake is refused before anything is ordered.
          unanswered:
            choice.success && request.success ? withUnanswered(tries, request.data) : tries,
        };
      },
    );
}

/** The same for "Оплатити" on the order's page, which has nothing typed. */
export function keepingPayment(pay: OrderAction): OrderAction {
  if (onServer()) return pay;
  return (previous, form) =>
    answerOr(
      () => pay(previous, form),
      () => after(previous),
    );
}
