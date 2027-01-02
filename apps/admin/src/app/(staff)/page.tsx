import { adminOverviewSchema, supportRequestCountSchema } from '@shop/contracts';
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
  const [loaded, requests] = await Promise.all([
    load(adminOverviewSchema, () => client.GET('/admin/overview')),
    load(supportRequestCountSchema, () => client.GET('/admin/support-requests/count')),
  ]);
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {loaded.ok ? (
        <Overview overview={loaded.data} requests={requests.ok ? requests.data.waiting : null} />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
