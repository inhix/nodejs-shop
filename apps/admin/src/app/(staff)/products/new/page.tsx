import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { categoryOptions } from '../../../../categories/category-tree';
import { loadCategories } from '../../../../categories/load-categories';
import { NewProductForm } from '../../../../products/new-product-form';
import { ProductFrame, ProductUnavailable } from '../../../../products/product-frame';
import { requireStaff } from '../../../../staff/current-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ProductForm');
  return { title: t('newTitle') };
}

/** A new product (#455), in `?category=` when it names one. */
export default async function NewProductPage({ searchParams }: PageProps<'/products/new'>) {
  await requireStaff();
  const t = await getTranslations('ProductForm');
  const { category } = await searchParams;
  const loaded = await loadCategories();
  if (!loaded.ok) return <ProductUnavailable />;
  const categories = categoryOptions(loaded.data.items);
  return (
    <ProductFrame title={t('newTitle')}>
      <p className="-mt-4 text-sm text-muted-foreground">{t('newAbout')}</p>
      <NewProductForm
        categories={categories}
        categoryId={categories.find(({ id }) => id === category)?.id}
      />
    </ProductFrame>
  );
}
