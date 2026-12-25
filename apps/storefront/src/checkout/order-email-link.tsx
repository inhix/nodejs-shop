'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { followOrderLink } from './order-link';
import type { OrderLinkResult } from './order-link';
import { openOrderFromLink } from './order-page-actions';

const TOKEN_IN_HASH = /^#token=([A-Za-z0-9_-]+)$/;
const noSubscription = () => () => undefined;

/**
 * Opens a guest order from the email's link (#334): the token is in the address's fragment
 * (`#token=…`), which browsers never send, so it is read here, handed to the server action that
 * keeps it in the httpOnly cookie, and removed from the address (ADR 0028), except while the shop
 * cannot tell whether it is right. `needed`: this browser cannot open the order yet, so the page
 * loads again once the token is kept; otherwise the token is only removed from the address.
 */
export function OrderEmailLink({ orderId, needed }: { orderId: string; needed: boolean }) {
  const hash = useSyncExternalStore(
    noSubscription,
    () => window.location.hash,
    () => '',
  );
  const token = TOKEN_IN_HASH.exec(hash)?.[1];
  const sent = useRef(false);
  const [result, setResult] = useState<OrderLinkResult | null>(null);

  useEffect(() => {
    // Once: React runs effects twice in development.
    if (token === undefined || sent.current) return;
    sent.current = true;
    if (!needed) {
      // This browser opens the order already: only take the token out of the address.
      dropToken();
      return;
    }
    void follow(orderId, token).then(setResult);
  }, [orderId, token, needed]);

  // Refused: the token has left the address. Otherwise it is there until the order opens.
  if (!needed || (token === undefined && result !== 'refused')) return null;
  return (
    <OrderLinkNotice
      result={result}
      onRetry={() => {
        if (token === undefined) return;
        setResult(null);
        void follow(orderId, token).then(setResult);
      }}
    />
  );
}

/** What the page says while the link opens the order (`null`), or when it did not. */
export function OrderLinkNotice({
  result,
  onRetry,
}: {
  result: OrderLinkResult | null;
  onRetry: () => void;
}) {
  const t = useTranslations('Order');
  if (result === 'refused' || result === 'unavailable') {
    return (
      <>
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {t(result === 'refused' ? 'linkRefused' : 'linkUnavailable')}
          </AlertDescription>
        </Alert>
        {result === 'unavailable' && (
          <Button type="button" className="h-11 self-start px-5" onClick={onRetry}>
            {t('linkRetry')}
          </Button>
        )}
      </>
    );
  }
  return <p role="status">{t('linkOpening')}</p>;
}

function addressWithoutToken(): string {
  return window.location.pathname + window.location.search;
}

function dropToken(): void {
  window.history.replaceState(window.history.state, '', addressWithoutToken());
}

function follow(orderId: string, token: string): Promise<OrderLinkResult> {
  return followOrderLink(() => openOrderFromLink(orderId, token), {
    // A fresh load of the address without the token. Not a router refresh: the router
    // would put back the address it knew, token included (#334).
    loadOrder: () => {
      window.location.replace(addressWithoutToken());
    },
    dropToken,
  });
}
