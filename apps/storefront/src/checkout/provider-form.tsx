'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

/**
 * LiqPay's checkout takes a posted form (`data` and `signature`, docs/vendor/liqpay): posted at
 * once, with a button in case the browser blocks it (#328). Its origin must be in the pages'
 * `form-action` (`PAYMENT_FORM_ORIGINS`).
 */
export function ProviderForm({
  action,
  fields,
}: {
  action: string;
  fields: Readonly<Record<string, string>>;
}) {
  const t = useTranslations('Checkout');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.submit();
  }, [action]);
  return (
    <form ref={form} method="post" action={action} className="flex flex-col items-start gap-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <p role="status" className="text-sm">
        {t('toProvider')}
      </p>
      <Button type="submit" variant="outline" size="sm">
        {t('toProviderButton')}
      </Button>
    </form>
  );
}
