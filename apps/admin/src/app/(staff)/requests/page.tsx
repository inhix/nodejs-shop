import { supportRequestListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../api-client';
import { RequestResults } from '../../../requests/request-results';
import {
  PAGE_SIZE,
  parseRequestsView,
  REQUEST_STATES,
  requestsHref,
} from '../../../requests/requests-view';
import { requireStaff } from '../../../staff/current-staff';
import { ListTabs } from '../../../staff/list-tabs';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Requests');
  return { title: t('title') };
}

/** What customers sent (#820): open ones, the longest waiting first, or done ones. */
export default async function RequestsPage({ searchParams }: PageProps<'/requests'>) {
  await requireStaff();
  const t = await getTranslations('Requests');
  const view = parseRequestsView(await searchParams);
  const client = await getApiClient();
  const loaded = await load(supportRequestListSchema, () =>
    client.GET('/admin/support-requests', { params: { query: { limit: PAGE_SIZE, ...view } } }),
  );
  // The state is checked above, so a 400 is a page marker the API cannot read.
  if (!loaded.ok && loaded.error.status === 400 && view.cursor !== undefined) {
    redirect(requestsHref({ state: view.state }));
  }
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('about')}</p>
      </div>
      <ListTabs
        label={t('tabs.label')}
        tabs={REQUEST_STATES.map((state) => ({
          href: requestsHref({ state }),
          text: t(`tabs.${state}`),
          current: state === view.state,
        }))}
      />
      <RequestResults view={view} loaded={loaded} />
    </div>
  );
}
