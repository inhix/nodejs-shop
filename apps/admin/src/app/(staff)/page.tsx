import { getTranslations } from 'next-intl/server';

import { ApiStatus } from '../../api-status/api-status';
import { requireStaff } from '../../staff/current-staff';

export default async function HomePage() {
  await requireStaff();
  const t = await getTranslations('Shell');
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('overview')}</h1>
      <ApiStatus />
    </div>
  );
}
