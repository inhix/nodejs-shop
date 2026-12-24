import { adminOverviewSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../api-client';
import { Overview } from '../../overview/overview';
import { requireStaff } from '../../staff/current-staff';

/** What needs a person now (#493): the first page after signing in. */
export default async function HomePage() {
  await requireStaff();
  const t = await getTranslations('Overview');
  const client = await getApiClient();
  const loaded = await load(adminOverviewSchema, () => client.GET('/admin/overview'));
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {loaded.ok ? (
        <Overview overview={loaded.data} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
