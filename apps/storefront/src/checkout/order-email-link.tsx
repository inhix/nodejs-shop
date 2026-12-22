'use client';

import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { openOrderFromLink } from './order-page-actions';

const TOKEN_IN_HASH = /^#token=([A-Za-z0-9_-]+)$/;
const noSubscription = () => () => undefined;

/**
 * Opens a guest order from the email's link (#334): the token is in the address's fragment
 * (`#token=…`), which browsers never send, so it is read here, handed to the server action that
 * keeps it in the httpOnly cookie, and removed from the address (ADR 0028). `needed`: this
 * browser cannot open the order yet, so the page loads again once the token is kept; otherwise
 * the token is only removed from the address.
 */
export function OrderEmailLink({ orderId, needed }: { orderId: string; needed: boolean }) {
  const t = useTranslations('Order');
  const hash = useSyncExternalStore(
    noSubscription,
    () => window.location.hash,
    () => '',
  );
  const token = TOKEN_IN_HASH.exec(hash)?.[1];
  const sent = useRef(false);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    // Once: React runs effects twice in development.
    if (token === undefined || sent.current) return;
    sent.current = true;
    const address = window.location.pathname + window.location.search;
    if (!needed) {
      // This browser opens the order already: only take the token out of the address.
      window.history.replaceState(window.history.state, '', address);
      return;
    }
    void openOrderFromLink(orderId, token).then((opened) => {
      if (opened) {
        // A fresh load of the address without the token. Not a router refresh: the router
        // would put back the address it knew, token included (#334).
        window.location.replace(address);
        return;
      }
      window.history.replaceState(window.history.state, '', address);
      setRefused(true);
    });
  }, [orderId, token, needed]);

  if (refused) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription>{t('linkRefused')}</AlertDescription>
      </Alert>
    );
  }
  if (token !== undefined && needed) {
    return <p role="status">{t('linkOpening')}</p>;
  }
  return null;
}
