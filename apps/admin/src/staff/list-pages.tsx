import { buttonVariants } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

interface ListPagesProps {
  /** The first page's address, when this is a later one. */
  first: string | undefined;
  /** The next page's address, when there is one. */
  next: string | undefined;
}

/** A list's paging; nothing when everything fits on one page. */
export function ListPages({ first, next }: ListPagesProps) {
  const t = useTranslations('ListPages');
  if (first === undefined && next === undefined) return null;
  return (
    <nav aria-label={t('label')} className="flex gap-2">
      {first !== undefined && (
        <Link href={first} className={buttonVariants({ variant: 'outline' })}>
          {t('first')}
        </Link>
      )}
      {next !== undefined && (
        <Link href={next} className={buttonVariants({ variant: 'outline' })}>
          {t('next')}
        </Link>
      )}
    </nav>
  );
}
