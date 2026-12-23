import type { StoreCategory } from '@shop/contracts';
import { useTranslations } from 'next-intl';

/** "3 тканини" for fabric, "8 товарів" for the rest (#392, decision 5). */
export function useCategoryTotal(): (category: StoreCategory) => string {
  const t = useTranslations();
  return ({ measure, productCount: count }) =>
    measure === 'length' ? t('Home.fabricTotal', { count }) : t('Catalog.total', { count });
}
