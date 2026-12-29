'use client';

import type { CardPaymentProvider } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';

import { checkoutError } from './checkout-errors';
import { keepingPayment } from './lost-order-answer';
import { payOrder } from './order-actions';
import { PaymentChoice } from './payment-choice';
import { ProviderForm } from './provider-form';

const send = keepingPayment(payOrder);

/**
 * "Оплатити" on the order page (#328, decision 2): a new card payment attempt for an order still
 * waiting for one, with the provider of the customer's choice.
 */
export function OrderPayForm({
  orderId,
  providers,
  initialKey,
}: {
  orderId: string;
  providers: readonly CardPaymentProvider[];
  initialKey: string;
}) {
  const t = useTranslations('Checkout');
  const locale = useLocale();
  const [state, action, pending] = useActionState(send, { at: 0, key: initialKey });
  const [provider, setProvider] = useState(
    providers.length === 1 ? `card:${providers[0] ?? ''}` : '',
  );
  if (state.providerForm !== undefined) {
    return <ProviderForm action={state.providerForm.action} fields={state.providerForm.fields} />;
  }
  const refusal = state.formError === undefined ? undefined : checkoutError(state.formError);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="provider" value={provider.replace(/^card:/, '')} />
      <PaymentChoice
        providers={providers}
        cashOnDelivery={false}
        codBlocked={null}
        value={provider}
        onChange={setProvider}
        error={state.fieldErrors?.provider === undefined ? undefined : t('fieldErrors.payment')}
      />
      {refusal !== undefined && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {refusal.key === 'connectionLost'
              ? t('payConnectionLost')
              : t(`errors.${refusal.key}`, { total: '' })}
          </AlertDescription>
        </Alert>
      )}
      <Button type="submit" className="h-12 self-start px-6" disabled={pending || provider === ''}>
        {pending ? t('placing') : t('payButton')}
      </Button>
    </form>
  );
}
