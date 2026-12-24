import { buttonVariants } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CategoryDelete } from '../../../../categories/category-delete';
import { CategoryForm } from '../../../../categories/category-form';
import { CategoriesUnavailable, CategoryPage } from '../../../../categories/category-page';
import { CategoryPhoto } from '../../../../categories/category-photo';
import { parentOptions } from '../../../../categories/category-tree';
import { loadCategories } from '../../../../categories/load-categories';
import { requireStaff } from '../../../../staff/current-staff';

type Props = PageProps<'/categories/[id]'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const loaded = await loadCategories();
  const category = loaded.ok ? loaded.data.items.find((item) => item.id === id) : undefined;
  const t = await getTranslations('Categories');
  return { title: category?.name.uk ?? t('title') };
}

/** One category: change, move or delete it (#443). */
export default async function EditCategoryPage({ params }: Props) {
  await requireStaff();
  const t = await getTranslations('CategoryForm');
  const { id } = await params;
  const loaded = await loadCategories();
  if (!loaded.ok) return <CategoriesUnavailable />;
  const { items } = loaded.data;
  const category = items.find((item) => item.id === id);
  if (category === undefined) notFound();
  return (
    <CategoryPage title={category.name.uk}>
      {parentOptions(items).some((option) => option.id === id) && (
        <Link
          href={`/categories/new?parent=${id}`}
          className={buttonVariants({ variant: 'outline', className: 'h-10 self-start px-4' })}
        >
          {t('addChild')}
        </Link>
      )}
      <CategoryForm category={category} parents={parentOptions(items, id)} />
      <CategoryPhoto category={category} />
      <CategoryDelete
        category={category}
        subcategories={items.filter((item) => item.parentId === id).length}
      />
    </CategoryPage>
  );
}
