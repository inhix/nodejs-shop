'use client';

import type { AdminOrder, AdminOrderAction, PaymentMethod } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField, formatMoney } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '../staff/lost-answer';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { ORDER_PAGE_ACTIONS } from './order-action-state';
import type { OrderActionState, OrderPageAction } from './order-action-state';
import { runOrderAction } from './order-actions';

/** Actions with a text, and the most it may hold (the API's limits). */
const MAX_TEXT = {
  cancel: 500,
  close_parcel: 500,
  return: 500,
  late_return: 500,
  record_refund: 100,
} as const;

type ActionWithText = keyof typeof MAX_TEXT;

const hasText = (action: OrderPageAction): action is ActionWithText => action in MAX_TEXT;

const send = keepingTyped<OrderActionState>(runOrderAction, (form) => ({
  action: ORDER_PAGE_ACTIONS.find((action) => action === form.get('action')),
  // Which refund's form it was, or the number typed there would be lost.
  refundId: form.has('refundId') ? typedIn(form, ['refundId']).refundId : undefined,
  result: 'unavailable',
  typed: typedIn(form, ['text']).text,
}));

interface OrderActionFormsProps {
  orderId: string;
  allowed: readonly AdminOrderAction[];
  method: PaymentMethod;
  /** Whose money cancelling the order is about: the shop still has it, or it already went back. */
  money: 'none' | 'held' | 'returned';
  /** Two can wait to be recorded at once, so each has a form of its own (#484 X4). */
  refunds: AdminOrder['refunds'];
}

/**
 * What staff can do with the order now, and what the last action came to. The result is shown
 * here, not in the action's own form: that form is gone once the action is no longer allowed.
 */
export function OrderActionForms(props: OrderActionFormsProps) {
  const { orderId, allowed, method, money, refunds } = props;
  const t = useTranslations('OrderActions');
  const tMoney = useTranslations('OrderMoney');
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLElement>(state, pending);
  const actions = ORDER_PAGE_ACTIONS.filter((action) => allowed.includes(action)).flatMap(
    (action): { action: OrderPageAction; refund?: AdminOrder['refunds'][number] }[] =>
      action === 'record_refund'
        ? refunds.filter((refund) => refund.recordable).map((refund) => ({ action, refund }))
        : [{ action }],
  );
  const { action: last, result } = state;
  if (actions.length === 0 && result === undefined) return null;

  const advice = {
    cancel: t(`cancel.advice.${money}`),
    close_parcel: t(`close_parcel.advice.${method}`),
    return: t(`return.advice.${method}`),
    late_return: t(`late_return.advice.${method}`),
    refund_by_transfer: t('refund_by_transfer.advice'),
    record_refund: t('record_refund.advice'),
    confirm_refund: t('confirm_refund.advice'),
  };
  const fields = (action: OrderPageAction, refundId?: string) => (
    <>
      {refundId !== undefined && <input type="hidden" name="refundId" value={refundId} />}
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="action" value={action} />
    </>
  );
  return (
    <section ref={area} aria-label={t('title')} className="flex flex-col gap-3">
      <div {...ANSWER} className="outline-none">
        {result !== undefined && (
          <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
            <AlertDescription>
              {result === 'done'
                ? last !== undefined && t(`${last}.done`)
                : t(`refusals.${result}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-3">
        {actions.map(({ action, refund }) => {
          if (action === 'start_fulfilment') {
            return (
              <form key={action} action={run}>
                {fields(action)}
                <Button type="submit" className="h-10 px-4" disabled={pending}>
                  {t('start_fulfilment.button')}
                </Button>
              </form>
            );
          }
          // LiqPay sends this one itself: staff only confirm that it arrived (#472 T6).
          const words = refund?.method === 'provider' ? 'confirm_refund' : action;
          const wasLast = last === action && state.refundId === refund?.id;
          return (
            // The browser's own disclosure: it opens on the page, also before scripts load.
            <details key={refund?.id ?? action} className="open:w-full">
              <summary
                className={buttonVariants({
                  variant: 'outline',
                  className:
                    'h-10 cursor-pointer list-none px-4 [&::-webkit-details-marker]:hidden',
                })}
              >
                {t(`${words}.button`)}
                {refund !== undefined && `: ${formatMoney(refund.amount, 'uk')}`}
              </summary>
              <form
                action={run}
                className="mt-3 flex max-w-xl flex-col gap-3 border-l-2 border-foreground pl-4"
              >
                {fields(action, refund?.id)}
                {refund !== undefined && (
                  <p className="text-sm">{tMoney(`refundReason.${refund.reason}`)}</p>
                )}
                <p className="text-sm">{advice[words]}</p>
                {hasText(action) && refund?.method !== 'provider' && (
                  <FormField
                    name="text"
                    id={`text-${refund?.id ?? action}`}
                    label={t(`${action}.field`)}
                    maxLength={MAX_TEXT[action]}
                    autoComplete="off"
                    required={action !== 'record_refund'}
                    defaultValue={wasLast ? state.typed : undefined}
                    error={wasLast && state.invalid ? t(`${action}.invalid`) : undefined}
                  />
                )}
                <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
                  {pending ? t('working') : t(`${words}.confirm`)}
                </Button>
              </form>
            </details>
          );
        })}
      </div>
    </section>
  );
}
