'use client';

import { Button } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

/**
 * For `error.tsx`: rendering a page threw, or an action's answer was lost, and then the action
 * may have worked (#477 V2). Never shows the error itself: it is in the server's log.
 */
export function UnexpectedError({ retry }: { retry: () => void }) {
  const t = useTranslations('Error');
  const heading = useRef<HTMLHeadingElement>(null);
  // It takes the place of what had the focus, so a screen reader has to be told.
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <div className="flex max-w-xl flex-col items-start gap-4">
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none">
        {t('title')}
      </h1>
      <p>{t('mayHaveWorked')}</p>
      <p>{t('connection')}</p>
      <div className="flex flex-wrap items-center gap-4">
        <Button type="button" className="h-10 px-4" onClick={retry}>
          {t('retry')}
        </Button>
        <Link href="/" className="underline underline-offset-4">
          {t('home')}
        </Link>
      </div>
    </div>
  );
}
