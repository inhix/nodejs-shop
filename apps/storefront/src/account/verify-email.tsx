'use client';

import { Alert, AlertDescription, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { Link } from '../i18n/navigation';
import {
  keepVerificationToken,
  takeKeptVerificationToken,
  takeTokenFromLocation,
} from './link-token';
import { verifyEmail } from './recovery-actions';
import type { VerifyEmailResult } from './recovery-actions';

type Status = 'pending' | VerifyEmailResult['result'];

/**
 * `/verify-email` (#316, decisions 1 and 2): confirms as soon as the page opens, with the token
 * read from the link's fragment and removed from the address. Once only: a second call would
 * find the token used (React runs effects twice in development).
 *
 * The link works only in the account it was sent for (#476 U1), so a visitor without a session, or
 * in another account, is sent to sign in and comes back here to finish.
 */
export function VerifyEmail() {
  const t = useTranslations('Verify');
  const [status, setStatus] = useState<Status>('pending');
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Whatever the link held goes to the server, which alone decides: a missing or malformed
    // token is an invalid link there, without a call to the API.
    const token = takeTokenFromLocation() ?? takeKeptVerificationToken();
    verifyEmail(token).then(
      (answer) => {
        const signInFirst = answer.result === 'signIn' || answer.result === 'otherAccount';
        if (signInFirst && token !== null) keepVerificationToken(token);
        setStatus(answer.result);
      },
      () => {
        setStatus('error');
      },
    );
  }, []);

  const signInFirst = status === 'signIn' || status === 'otherAccount';
  return (
    <div className="flex flex-col gap-4" aria-live="polite">
      <noscript>
        <p className="text-sm text-muted-foreground">{t('needsScript')}</p>
      </noscript>
      {/* While pending the page says nothing: without scripts nothing is being confirmed, and
          with them the answer takes a moment. */}
      {status === 'verified' && (
        <Alert role="status">
          <AlertDescription>{t('verified')}</AlertDescription>
        </Alert>
      )}
      {(status === 'invalid' || status === 'error') && (
        <Alert variant="destructive">
          <AlertDescription>{t(status)}</AlertDescription>
        </Alert>
      )}
      {signInFirst && (
        <>
          <Alert role="status">
            <AlertDescription>{t(status)}</AlertDescription>
          </Alert>
          <Link
            href={{ pathname: '/login', query: { next: '/verify-email' } }}
            className={buttonVariants({ className: 'h-11 px-5' })}
          >
            {t('toSignIn')}
          </Link>
          <p className="text-sm text-muted-foreground">
            {t('noPassword')}{' '}
            <Link href="/reset-password" className="font-medium underline underline-offset-4">
              {t('toReset')}
            </Link>
          </p>
        </>
      )}
      {status !== 'pending' && !signInFirst && (
        <Link
          href="/account"
          className={buttonVariants({ variant: 'outline', className: 'h-11 px-5' })}
        >
          {t('toAccount')}
        </Link>
      )}
    </div>
  );
}
