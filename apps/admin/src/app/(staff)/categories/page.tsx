import { Alert, AlertDescription, buttonVariants } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { CategoryTreeView } from '../../../categories/category-tree-view';
import { loadCategories } from '../../../categories/load-categories';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Categories');
  return { title: t('title') };
}

/** The category tree in the order customers see (#442). */
export default async function CategoriesPage({ searchParams }: PageProps<'/categories'>) {
  await requireStaff();
  const t = await getTranslations('Categories');
  const { done } = await searchParams;
  const loaded = await loadCategories();
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('about')}</p>
        <Link
          href="/categories/new"
          className={buttonVariants({ className: 'mt-2 h-10 self-start px-4' })}
        >
          {t('add')}
        </Link>
      </div>
      {(done === 'created' || done === 'deleted') && (
        <Alert role="status">
          <AlertDescription>{t(`done.${done}`)}</AlertDescription>
        </Alert>
      )}
      {!loaded.ok ? (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      ) : loaded.data.items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{t('empty')}</p>
      ) : (
        <CategoryTreeView items={loaded.data.items} />
      )}
    </div>
  );
}
