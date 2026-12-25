'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';

import { buyAgain, cancelOrder, switchToCod } from './order-page-actions';
import type { OrderActionState } from './order-page-actions';
import { orderErrorKey } from './order-page-rules';

const IDLE: OrderActionState = { at: 0 };

function Refusal({ code }: { code: string | undefined }) {
  const t = useTranslations('Order.errors');
  if (code === undefined) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{t(orderErrorKey(code))}</AlertDescription>
    </Alert>
  );
}

function OrderFields({ orderId }: { orderId: string }) {
  const locale = useLocale();
  return (
    <>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="locale" value={locale} />
    </>
  );
}

/**
 * "Скасувати замовлення" (decision 3): the first press asks, on the page and without a pop-up;
 * "Так, скасувати" cancels; "Ні" takes the question back. Each is a submit button, so they work
 * without JavaScript.
 */
export function CancelOrderForm({ orderId }: { orderId: string }) {
  const t = useTranslations('Order');
  const [state, action, pending] = useActionState(cancelOrder, IDLE);
  const asking = state.confirmCancel === true || state.error !== undefined;
  return (
    <form action={action} className="flex flex-col gap-3">
      <OrderFields orderId={orderId} />
      {asking ? (
        <CancelQuestion error={state.error} />
      ) : (
        <Button type="submit" variant="outline" className="h-11 self-start px-5" disabled={pending}>
          {t('cancel')}
        </Button>
      )}
    </form>
  );
}

export function CancelQuestion({ error }: { error: string | undefined }) {
  const t = useTranslations('Order');
  const { pending, data } = useFormStatus();
  // "Ні" is sent as well, and must not say that the order is being cancelled.
  const cancelling = pending && data.get('step') === 'confirm';
  return (
    <>
      <p className="text-sm font-medium">{t('cancelQuestion')}</p>
      <Refusal code={error} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" name="step" value="confirm" variant="destructive" disabled={pending}>
          {cancelling ? t('cancelling') : t('cancelYes')}
        </Button>
        <Button type="submit" name="step" value="back" variant="outline" disabled={pending}>
          {t('cancelNo')}
        </Button>
      </div>
    </>
  );
}

/** "Оплатити при отриманні" (decision 4): for a card order waiting for payment, to a branch. */
export function SwitchToCodForm({ orderId }: { orderId: string }) {
  const t = useTranslations('Order');
  const [state, action, pending] = useActionState(switchToCod, IDLE);
  return (
    <form action={action} className="flex flex-col gap-2">
      <OrderFields orderId={orderId} />
      <p className="text-sm text-muted-foreground">{t('switchHint')}</p>
      <Refusal code={state.error} />
      <Button type="submit" variant="outline" className="h-11 self-start px-5" disabled={pending}>
        {pending ? t('switching') : t('switch')}
      </Button>
    </form>
  );
}

/** "Купити знову" (decision 5): the order's items into the cart at today's prices. */
export function BuyAgainForm({ orderId }: { orderId: string }) {
  const t = useTranslations('Order');
  const [state, action, pending] = useActionState(buyAgain, IDLE);
  return (
    <form action={action} className="flex flex-col gap-2">
      <OrderFields orderId={orderId} />
      <Refusal code={state.error} />
      <Button type="submit" className="h-12 self-start px-6" disabled={pending}>
        {pending ? t('buyingAgain') : t('buyAgain')}
      </Button>
    </form>
  );
}
