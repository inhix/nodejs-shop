'use client';

import type { CardPaymentProvider } from '@shop/contracts';
import { useTranslations } from 'next-intl';

/**
 * The payment choice (#328, decision 3): one flat list of the card providers switched on and
 * cash on delivery. Cash on delivery is greyed out, with the reason, for a parcel locker: Nova
 * Poshta takes no cash there (ADR 0020).
 */
export function PaymentChoice({
  providers,
  cashOnDelivery,
  locker,
  value,
  onChange,
  error,
}: {
  providers: readonly CardPaymentProvider[];
  cashOnDelivery: boolean;
  locker: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const t = useTranslations('Checkout');
  const options = [
    ...providers.map((provider) => ({
      value: `card:${provider}`,
      label: t(`pay.${provider}`),
      note: t(`payNote.${provider}`),
      disabled: false,
    })),
    ...(cashOnDelivery
      ? [
          {
            value: 'cod',
            label: t('pay.cod'),
            note: locker ? t('payNote.codLocker') : t('payNote.cod'),
            disabled: locker,
          },
        ]
      : []),
  ];
  return (
    <fieldset
      // A new locker state remounts the options, so cash on delivery is unticked when it goes.
      key={String(locker)}
      className="flex flex-col gap-2"
      aria-describedby={error === undefined ? undefined : 'payment-error'}
    >
      <legend className="mb-2 font-heading text-2xl font-semibold">{t('payment')}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer items-start gap-3 border p-4 text-sm has-[:checked]:border-foreground has-[:checked]:shadow-[inset_0_0_0_1px_var(--foreground)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
        >
          <input
            type="radio"
            name="payment"
            value={option.value}
            // Uncontrolled: React resets a form after its action, and a reset restores this,
            // so the choice survives a refusal (a controlled radio would come back unticked).
            defaultChecked={value === option.value}
            disabled={option.disabled}
            onChange={() => {
              onChange(option.value);
            }}
            className="mt-0.5 size-4 accent-primary"
          />
          <span className="flex flex-col">
            <span className="font-semibold">{option.label}</span>
            <span className="text-muted-foreground">{option.note}</span>
          </span>
        </label>
      ))}
      {options.length === 0 && <p className="text-sm text-destructive">{t('errors.cardsOff')}</p>}
      {error !== undefined && (
        <p id="payment-error" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
