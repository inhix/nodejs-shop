import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CategoryForm } from '../../../../categories/category-form';
import { CategoriesUnavailable, CategoryPage } from '../../../../categories/category-page';
import { parentOptions } from '../../../../categories/category-tree';
import { loadCategories } from '../../../../categories/load-categories';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('CategoryForm');
  return { title: t('newTitle') };
}

/** A new category (#443), under `?parent=` when it names one that can have more. */
export default async function NewCategoryPage({ searchParams }: PageProps<'/categories/new'>) {
  await requireStaff();
  const t = await getTranslations('CategoryForm');
  const { parent } = await searchParams;
  const loaded = await loadCategories();
  if (!loaded.ok) return <CategoriesUnavailable />;
  const parents = parentOptions(loaded.data.items);
  return (
    <CategoryPage title={t('newTitle')}>
      <CategoryForm
        parents={parents}
        parentId={parents.find((option) => option.id === parent)?.id}
      />
    </CategoryPage>
  );
}
