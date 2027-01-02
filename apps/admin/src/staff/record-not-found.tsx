import Link from 'next/link';
import { useTranslations } from 'next-intl';

const LISTS = {
  order: '/orders',
  product: '/products',
  category: '/categories',
  discount: '/discounts',
  request: '/requests',
  user: '/users',
  help: '/help',
} as const;

/** For a record page's `not-found.tsx`: the address names nothing, or it was deleted. */
export function RecordNotFound({ record }: { record: keyof typeof LISTS }) {
  const t = useTranslations(`NotFound.${record}`);
  return (
    <div className="flex max-w-xl flex-col items-start gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p>{t('description')}</p>
      <Link href={LISTS[record]} className="underline underline-offset-4">
        {t('list')}
      </Link>
    </div>
  );
}
