'use client';

import type { LastDelivery, PickupPoint } from '@shop/contracts';
import { Button, ChosenPoint, DeliveryPicker } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

/**
 * What became of the branch of the customer's last order (#753): still chosen, left for another
 * by the customer, or dropped because it is a locker and the order is paid on delivery.
 */
export type RememberedPoint = 'kept' | 'left' | 'dropped';

interface DeliveryChoiceProps {
  last: LastDelivery['last'];
  remembered: RememberedPoint;
  error?: string;
  /** The customer wants another point. */
  onLeave: () => void;
  onPointChange: (point: PickupPoint | null) => void;
}

/** The branch of the last order, chosen already, or the search for one. */
export function DeliveryChoice({
  last,
  remembered,
  error,
  onLeave,
  onPointChange,
}: DeliveryChoiceProps) {
  const t = useTranslations('Checkout');
  const locale = useLocale();
  const search = useRef<HTMLDivElement>(null);
  // The button that led here is gone; after a payment choice the focus stays where it is.
  useEffect(() => {
    if (last !== null && remembered === 'left') search.current?.querySelector('input')?.focus();
  }, [last, remembered]);
  if (last !== null && remembered === 'kept') {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">{t('lastPoint')}</p>
        <input type="hidden" name="pickupPointId" value={last.point.id} />
        <ChosenPoint t={t} locale={locale} point={last.point} />
        {error !== undefined && <p className="text-sm text-destructive">{error}</p>}
        <Button type="button" variant="outline" className="h-11 self-start px-4" onClick={onLeave}>
          {t('otherPoint')}
        </Button>
      </div>
    );
  }
  return (
    <div ref={search} className="flex flex-col gap-4">
      <p role="status" className="text-sm empty:hidden">
        {remembered === 'dropped' ? t('lockerDropped') : null}
      </p>
      <DeliveryPicker
        t={t}
        locale={locale}
        initialCity={last?.city}
        error={error}
        onPointChange={onPointChange}
      />
    </div>
  );
}
