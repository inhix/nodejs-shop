'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';

/**
 * Shown when rendering a page throws. The error itself is logged on the server; its message is
 * never shown, because in production it is a generic digest and in development it may be internal.
 */
export default function ErrorPage({ retry }: { retry: () => void }) {
  const t = useTranslations('Error');
  return (
    <div className="flex max-w-xl flex-col items-start gap-4">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      <p className="text-muted-foreground">{t('description')}</p>
      <Button onClick={retry} className="h-12 px-6">
        {t('retry')}
      </Button>
    </div>
  );
}
