import type { AdminProduct } from '@shop/contracts';
import { Alert, AlertDescription } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { ProductStatusBadge } from './product-status-badge';

interface ProductFrameProps {
  title?: string;
  status?: AdminProduct['status'];
  children: ReactNode;
}

/** The frame of the pages for one product: the way back, the title and the status. */
export function ProductFrame({ title, status, children }: ProductFrameProps) {
  const t = useTranslations('Product');
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div className="flex flex-col items-start gap-2">
        <Link href="/products" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        {title !== undefined && (
          <h1 className="max-w-full text-2xl font-semibold break-words">{title}</h1>
        )}
        {status !== undefined && <ProductStatusBadge status={status} />}
      </div>
      {children}
    </div>
  );
}

export function ProductUnavailable() {
  const t = useTranslations('Product');
  return (
    <ProductFrame>
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    </ProductFrame>
  );
}
