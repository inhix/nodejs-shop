import { Alert, AlertDescription } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/** The frame of the pages for one category: the way back and the title. */
export function CategoryPage({ title, children }: { title?: string; children: ReactNode }) {
  const t = useTranslations('CategoryForm');
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/categories" className="self-start text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        {title !== undefined && <h1 className="text-2xl font-semibold">{title}</h1>}
      </div>
      {children}
    </div>
  );
}

export function CategoriesUnavailable() {
  const t = useTranslations('CategoryForm');
  return (
    <CategoryPage>
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    </CategoryPage>
  );
}
