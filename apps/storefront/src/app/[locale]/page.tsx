import { useTranslations } from 'next-intl';

import { ApiStatus } from '../../api-status/api-status';

export default function HomePage() {
  const t = useTranslations('Shop');
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="text-3xl font-semibold">{t('name')}</h1>
      <ApiStatus />
    </div>
  );
}
