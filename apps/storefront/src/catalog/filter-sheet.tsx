'use client';

import { Button, Dialog, DialogContent, DialogTitle, DialogTrigger } from '@shop/ui';
import { SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/**
 * The filters below 1024 px (#355): a button with the number of filters set ("Фільтри · 2") that
 * opens them as a full-screen sheet. The page keys it by its filters, so applying them (a new
 * URL) closes it. The content (categories and the filters form) is rendered by the server.
 */
export function FilterSheet({ count, children }: { count: number; children: ReactNode }) {
  const t = useTranslations('Catalog.filters');
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-10 w-full">
          <SlidersHorizontal aria-hidden="true" />
          {count > 0 ? t('openCount', { count }) : t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t('close')}
        aria-describedby={undefined}
        // Focus the sheet, not its first field: a phone would open the keyboard over it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
        className="top-0 left-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-6 overflow-y-auto p-4 pb-0 text-base ring-0 sm:max-w-none"
      >
        <DialogTitle className="font-heading text-xl font-semibold">{t('title')}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
