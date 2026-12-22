'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';

/** How often and how long the page re-checks a payment the bank may still confirm (#334). */
export const WAIT_EVERY_MS = 3000;
export const WAIT_FOR_MS = 60_000;

/**
 * While the latest card payment is still open (decision 2), the page asks the API again every
 * few seconds for up to a minute, with the actions hidden so nobody pays twice while the bank's
 * confirmation is on its way. Then the actions come back, with a note. The redirect back from
 * the bank is never taken as payment (ADR 0019): only the order's status says so.
 */
export function PaymentWait({ waiting, children }: { waiting: boolean; children: ReactNode }) {
  const t = useTranslations('Order');
  const router = useRouter();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!waiting || gaveUp) return;
    const every = window.setInterval(() => {
      router.refresh();
    }, WAIT_EVERY_MS);
    const until = window.setTimeout(() => {
      setGaveUp(true);
      // A reload should not wait again: drop `?from=bank` from the address.
      const url = new URL(window.location.href);
      url.searchParams.delete('from');
      window.history.replaceState(window.history.state, '', url.pathname + url.search);
    }, WAIT_FOR_MS);
    return () => {
      window.clearInterval(every);
      window.clearTimeout(until);
    };
  }, [waiting, gaveUp, router]);

  if (!waiting) return children;
  if (!gaveUp) {
    return (
      <p role="status" className="text-sm" aria-live="polite">
        {t('checkingPayment')}
      </p>
    );
  }
  return (
    <>
      <p className="text-sm">{t('alreadyPaid')}</p>
      {children}
    </>
  );
}
