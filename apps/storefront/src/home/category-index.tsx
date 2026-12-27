import type { StoreCategory } from '@shop/contracts';
import { formatMoney, perMetre } from '@shop/ui';
import { ArrowRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { useCategoryTotal } from '../catalog/category-total';
import { Link } from '../i18n/navigation';
import { SmallImage } from '../images/small-image';

/**
 * The home page's categories as E1's index (#353, #392): a photo, the name, the number of
 * products and the lowest price, in rows under an ink rule; two columns from 768 px.
 */
export function CategoryIndex({ categories }: { categories: StoreCategory[] }) {
  return (
    <ul className="grid border-t border-foreground md:grid-cols-2 md:gap-x-10">
      {categories.map((category) => (
        <li key={category.id} className="border-b">
          <Link href={`/catalog/${category.slug}`} className="group flex items-center gap-4 py-3">
            <SmallImage
              url={category.imageUrl}
              copies={category.imageCopies}
              drawnWidth="64px"
              className="size-16"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-lg leading-snug font-semibold group-hover:underline group-hover:underline-offset-4">
                {category.name}
              </span>{' '}
              <CategoryFacts category={category} />
            </span>
            <ArrowRight
              aria-hidden="true"
              className="ml-auto size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-foreground"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "3 тканини · від 245,50 ₴/м"; only the count when the category has no one kind of price. */
function CategoryFacts({ category }: { category: StoreCategory }) {
  const t = useTranslations('Catalog.product');
  const total = useCategoryTotal()(category);
  const locale = useLocale();
  const { measure, priceFrom } = category;
  const fabric = measure === 'length';
  return (
    <span className="text-sm text-muted-foreground">
      {priceFrom === null
        ? total
        : `${total} · ${t('priceFrom', {
            price: `${formatMoney(priceFrom, locale)}${fabric ? perMetre(locale) : ''}`,
          })}`}
    </span>
  );
}
