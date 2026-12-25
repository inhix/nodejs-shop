'use client';

import type { AdminOrderAction, PaymentMethod } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '../staff/lost-answer';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { ORDER_PAGE_ACTIONS } from './order-action-state';
import type { OrderActionState, OrderPageAction } from './order-action-state';
import { runOrderAction } from './order-actions';

/** Actions with a text, and the most it may hold (the API's limits). */
const MAX_TEXT = { cancel: 500, close_parcel: 500, return: 500, record_refund: 100 } as const;

type ActionWithText = keyof typeof MAX_TEXT;

const hasText = (action: OrderPageAction): action is ActionWithText => action in MAX_TEXT;

const send = keepingTyped<OrderActionState>(runOrderAction, (form) => ({
  action: ORDER_PAGE_ACTIONS.find((action) => action === form.get('action')),
  result: 'unavailable',
  typed: typedIn(form, ['text']).text,
}));

interface OrderActionFormsProps {
  orderId: string;
  allowed: readonly AdminOrderAction[];
  method: PaymentMethod;
  /** Whose money cancelling the order is about: the shop still has it, or it already went back. */
  money: 'none' | 'held' | 'returned';
}

/**
 * What staff can do with the order now, and what the last action came to. The result is shown
 * here, not in the action's own form: that form is gone once the action is no longer allowed.
 */
export function OrderActionForms({ orderId, allowed, method, money }: OrderActionFormsProps) {
  const t = useTranslations('OrderActions');
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLElement>(state, pending);
  const actions = ORDER_PAGE_ACTIONS.filter((action) => allowed.includes(action));
  const { action: last, result } = state;
  if (actions.length === 0 && result === undefined) return null;

  const advice = {
    cancel: t(`cancel.advice.${money}`),
    close_parcel: t(`close_parcel.advice.${method}`),
    return: t(`return.advice.${method}`),
    refund_by_transfer: t('refund_by_transfer.advice'),
    record_refund: t('record_refund.advice'),
  };
  const fields = (action: OrderPageAction) => (
    <>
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
        {actions.map((action) =>
          action === 'start_fulfilment' ? (
            <form key={action} action={run}>
              {fields(action)}
              <Button type="submit" className="h-10 px-4" disabled={pending}>
                {t('start_fulfilment.button')}
              </Button>
            </form>
          ) : (
            // The browser's own disclosure: it opens on the page, also before scripts load.
            <details key={action} className="open:w-full">
              <summary
                className={buttonVariants({
                  variant: 'outline',
                  className:
                    'h-10 cursor-pointer list-none px-4 [&::-webkit-details-marker]:hidden',
                })}
              >
                {t(`${action}.button`)}
              </summary>
              <form
                action={run}
                className="mt-3 flex max-w-xl flex-col gap-3 border-l-2 border-foreground pl-4"
              >
                {fields(action)}
                <p className="text-sm">{advice[action]}</p>
                {hasText(action) && (
                  <FormField
                    name="text"
                    label={t(`${action}.field`)}
                    maxLength={MAX_TEXT[action]}
                    autoComplete="off"
                    required={action !== 'record_refund'}
                    defaultValue={last === action ? state.typed : undefined}
                    error={last === action && state.invalid ? t(`${action}.invalid`) : undefined}
                  />
                )}
                <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
                  {pending ? t('working') : t(`${action}.confirm`)}
                </Button>
              </form>
            </details>
          ),
        )}
      </div>
    </section>
  );
}
