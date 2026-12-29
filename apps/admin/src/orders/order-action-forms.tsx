'use client';

import type { AdminOrder, AdminOrderAction, PaymentMethod } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField, formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '@shop/next-session/lost-answer';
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
  record_receipt: 64,
} as const;

type ActionWithText = keyof typeof MAX_TEXT;

const hasText = (action: OrderPageAction): action is ActionWithText => action in MAX_TEXT;

const send = keepingTyped<OrderActionState>(runOrderAction, (form) => ({
  action: ORDER_PAGE_ACTIONS.find((action) => action === form.get('action')),
  // Which refund's or receipt's form it was, or the number typed there would be lost.
  refundId: form.has('refundId') ? typedIn(form, ['refundId']).refundId : undefined,
  receiptId: form.has('receiptId') ? typedIn(form, ['receiptId']).receiptId : undefined,
  result: 'unavailable',
  typed: typedIn(form, ['text']).text,
}));

interface OrderActionFormsProps {
  orderId: string;
  /** For the text of a bank transfer. */
  number: number;
  allowed: readonly AdminOrderAction[];
  method: PaymentMethod;
  /** Whose money cancelling the order is about: the shop still has it, or it already went back. */
  money: 'none' | 'held' | 'returned';
  /** Two can wait to be recorded at once, so each has a form of its own (#484 X4). */
  refunds: AdminOrder['refunds'];
  /** A sale's and its return's can both be missing (#433 R3). */
  receipts: AdminOrder['receipts'];
}

/** One form: some actions have one for each refund or receipt they can be about. */
interface ActionForm {
  readonly action: OrderPageAction;
  readonly refund?: AdminOrder['refunds'][number];
  readonly receipt?: AdminOrder['receipts'][number];
}

/**
 * What staff can do with the order now, and what the last action came to. The result is shown
 * here, not in the action's own form: that form is gone once the action is no longer allowed.
 */
export function OrderActionForms(props: OrderActionFormsProps) {
  const { orderId, number, allowed, method, money, refunds, receipts } = props;
  const t = useTranslations('OrderActions');
  const locale = useLocale();
  const tMoney = useTranslations('OrderMoney');
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLElement>(state, pending);
  const actions = ORDER_PAGE_ACTIONS.filter((action) => allowed.includes(action)).flatMap(
    (action): ActionForm[] => {
      if (action === 'record_refund') {
        return refunds.filter((refund) => refund.recordable).map((refund) => ({ action, refund }));
      }
      if (action === 'record_receipt') {
        const missing = receipts.filter((receipt) => receipt.recordable);
        return missing.map((receipt) => ({ action, receipt }));
      }
      return [{ action }];
    },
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
    // Different for a sale and a return, see below.
    record_receipt: undefined,
  };
  const fields = ({ action, refund, receipt }: ActionForm) => (
    <>
      {refund !== undefined && <input type="hidden" name="refundId" value={refund.id} />}
      {receipt !== undefined && <input type="hidden" name="receiptId" value={receipt.id} />}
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
        {actions.map((form) => {
          const { action, refund, receipt } = form;
          if (action === 'start_fulfilment') {
            return (
              <form key={action} action={run}>
                {fields(form)}
                <Button type="submit" className="h-10 px-4" disabled={pending}>
                  {t('start_fulfilment.button')}
                </Button>
              </form>
            );
          }
          // LiqPay sends this one itself: staff only confirm that it arrived (#472 T6).
          const words = refund?.method === 'provider' ? 'confirm_refund' : action;
          const item = refund?.id ?? receipt?.id;
          const wasLast =
            last === action && state.refundId === refund?.id && state.receiptId === receipt?.id;
          return (
            // The browser's own disclosure: it opens on the page, also before scripts load.
            <details key={item ?? action} className="open:w-full">
              <summary
                className={buttonVariants({
                  variant: 'outline',
                  className:
                    'h-10 cursor-pointer list-none px-4 [&::-webkit-details-marker]:hidden',
                })}
              >
                {t(`${words}.button`)}
                {refund !== undefined && `: ${formatMoney(refund.amount, locale)}`}
                {receipt !== undefined &&
                  `: ${t(`record_receipt.kind.${receipt.kind}`)}, ${formatMoney(receipt.amount, locale)}`}
              </summary>
              <form
                action={run}
                className="mt-3 flex max-w-xl flex-col gap-3 border-l-2 border-foreground pl-4"
              >
                {fields(form)}
                {refund !== undefined && (
                  <p className="text-sm">{tMoney(`refundReason.${refund.reason}`)}</p>
                )}
                <p className="text-sm">
                  {receipt === undefined
                    ? advice[words]
                    : t(`record_receipt.advice.${receipt.kind}`)}
                </p>
                {refund?.method === 'bank_transfer' && (
                  <TransferRules refund={refund} number={number} method={method} />
                )}
                {hasText(action) && refund?.method !== 'provider' && (
                  <FormField
                    name="text"
                    id={`text-${item ?? action}`}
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

/** Above this sum a return needs a signed act (the owner's rule, #433 R9): 100 UAH in kopiykas. */
const ACT_ABOVE = 10_000;

/** What the bank transfer must say, and the paper that goes with it. */
function TransferRules({
  refund,
  number,
  method,
}: {
  refund: AdminOrder['refunds'][number];
  number: number;
  method: AdminOrder['paymentMethod'];
}) {
  const t = useTranslations('OrderActions.record_refund');
  // Cash on delivery is paid when the parcel is collected, so its refund is always for goods that
  // came back. A card order may have been cancelled before it was sent.
  const goodsCameBack = refund.reason === 'order' && method === 'cod';
  return (
    <>
      <p className="text-sm">{t(goodsCameBack ? 'purpose.goods' : 'purpose.order', { number })}</p>
      {refund.reason === 'order' && refund.amount.amount > ACT_ABOVE && (
        <p className="text-sm">{t('act')}</p>
      )}
    </>
  );
}
