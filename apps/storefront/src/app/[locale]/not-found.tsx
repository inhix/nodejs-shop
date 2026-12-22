import { buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../../i18n/navigation';

/** Shown for `notFound()` in a page and, through `[...rest]`, for every unknown URL. */
export default function NotFound() {
  const t = useTranslations('NotFound');
  return (
    <div className="flex max-w-xl flex-col items-start gap-4">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('title')}
      </h1>
      <p className="text-muted-foreground">{t('description')}</p>
      <Link href="/" className={buttonVariants({ className: 'h-12 px-6' })}>
        {t('home')}
      </Link>
    </div>
  );
}
