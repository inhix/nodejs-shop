import { buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../../i18n/navigation';

/** Shown for `notFound()` in a page and, through `[...rest]`, for every unknown URL. */
export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <div className="flex max-w-xl flex-col items-start gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <p className="text-muted-foreground">{t('description')}</p>
      <Link href="/" className={buttonVariants()}>
        {t('home')}
      </Link>
    </div>
  );
}
