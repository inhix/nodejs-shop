'use client';

import { Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';

import { AuthField } from '../account/auth-field';
import { DeliveryPicker } from './delivery-picker';

export interface CheckoutPrefill {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email?: string;
}

/**
 * The checkout's contacts and delivery (#326). Placing the order (payment, discount code, the
 * submit) comes in the next part (#307, 5e-2); until then the button is disabled. The names go
 * on the Nova Poshta waybill, which the recipient's ID must match.
 */
export function CheckoutForm({ prefill }: { prefill: CheckoutPrefill }) {
  const t = useTranslations('Checkout');
  const locale = useLocale();
  return (
    <form className="flex flex-col gap-8" noValidate>
      <input type="hidden" name="locale" value={locale} />
      <section aria-labelledby="checkout-contacts" className="flex flex-col gap-4">
        <h2 id="checkout-contacts" className="text-xl font-semibold">
          {t('contacts')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('namesHint')}</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <AuthField
            name="lastName"
            autoComplete="family-name"
            required
            label={t('lastName')}
            defaultValue={prefill.lastName}
          />
          <AuthField
            name="firstName"
            autoComplete="given-name"
            required
            label={t('firstName')}
            defaultValue={prefill.firstName}
          />
          <AuthField name="paternalName" autoComplete="additional-name" label={t('paternalName')} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <AuthField
            name="email"
            type="email"
            autoComplete="email"
            required
            label={t('email')}
            defaultValue={prefill.email}
          />
          <AuthField
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            required
            label={t('phone')}
            placeholder="+380 67 123 45 67"
          />
        </div>
      </section>
      <section aria-labelledby="checkout-delivery" className="flex flex-col gap-4">
        <h2 id="checkout-delivery" className="text-xl font-semibold">
          {t('delivery')}
        </h2>
        <noscript>
          <p className="text-sm text-destructive">{t('needsScript')}</p>
        </noscript>
        <DeliveryPicker />
      </section>
      <div className="flex flex-col items-start gap-1">
        {/* Placing the order arrives in the next part (#307, 5e-2). */}
        <Button type="submit" disabled aria-describedby="place-order-note">
          {t('placeOrder')}
        </Button>
        <p id="place-order-note" className="text-sm text-muted-foreground">
          {t('placeOrderSoon')}
        </p>
      </div>
    </form>
  );
}
