import { adminCategoryListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { CategoryTreeView } from '../../../categories/category-tree-view';
import { requireStaff } from '../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Categories');
  return { title: t('title') };
}

/** The category tree in the order customers see (#442). */
export default async function CategoriesPage() {
  await requireStaff();
  const t = await getTranslations('Categories');
  const client = await getApiClient();
  const loaded = await load(adminCategoryListSchema, () => client.GET('/admin/categories'));
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('about')}</p>
      </div>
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
