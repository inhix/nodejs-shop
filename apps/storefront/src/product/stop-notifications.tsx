'use client';

import { Alert, AlertDescription, Button, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

import { takeTokenFromLocation } from '../account/link-token';
import { Link } from '../i18n/navigation';
import { stopBackInStock } from './back-in-stock-actions';
import type { StopResult } from './back-in-stock-actions';

/** This link's token holds a sealed address, so it is longer than the others (ADR 0055). */
const TOKEN_LENGTH = 1_000;

/**
 * `/stop-notifications#token=…` (#751), from the "back in stock" email: takes the address off every
 * waiting list as soon as the page opens. Doing it twice is no error.
 */
export function StopNotifications() {
  const t = useTranslations('StopNotifications');
  const [status, setStatus] = useState<'pending' | StopResult>('pending');
  const started = useRef(false);
  // Out of the address, so "Спробувати ще раз" needs it here.
  const token = useRef<string | null>(null);
  const stop = useCallback(() => {
    setStatus('pending');
    stopBackInStock(token.current).then(setStatus, () => {
      setStatus('error');
    });
  }, []);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    token.current = takeTokenFromLocation(TOKEN_LENGTH);
    stop();
  }, [stop]);
  return (
    <div className="flex flex-col gap-4" aria-live="polite">
      <noscript>
        <p className="text-sm text-muted-foreground">{t('needsScript')}</p>
      </noscript>
      {status !== 'pending' && (
        <Alert
          variant={status === 'stopped' ? 'default' : 'destructive'}
          {...(status === 'stopped' && { role: 'status' })}
        >
          <AlertDescription>{t(status)}</AlertDescription>
        </Alert>
      )}
      {status === 'error' && (
        <Button type="button" className="h-11 px-5" onClick={stop}>
          {t('retry')}
        </Button>
      )}
      {status !== 'pending' && (
        <Link
          href="/catalog"
          className={buttonVariants({ variant: 'outline', className: 'h-11 px-5' })}
        >
          {t('toCatalog')}
        </Link>
      )}
    </div>
  );
}
