import { idParamsSchema, supportRequestSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../../../../api-client';
import { RequestDetails } from '../../../../requests/request-details';
import { RequestStatus } from '../../../../requests/request-status';
import { RequestSteps } from '../../../../requests/request-steps';
import { requireStaff } from '../../../../staff/current-staff';

/** Without the customer's name: a title stays in the browser's history. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Requests');
  return { title: t('title') };
}

/** One request: what the customer wrote, and who answers (#820). The alerts' button opens it. */
export default async function RequestPage({ params }: PageProps<'/requests/[id]'>) {
  const user = await requireStaff();
  const id = idParamsSchema.safeParse(await params);
  if (!id.success) notFound();
  const client = await getApiClient();
  const loaded = await load(supportRequestSchema, () =>
    client.GET('/admin/support-requests/{id}', { params: { path: id.data } }),
  );
  if (!loaded.ok && loaded.error.status === 404) notFound();
  const t = await getTranslations('Request');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const request = loaded.data;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col items-start gap-2">
        <Link href="/requests" className="text-sm underline underline-offset-4">
          {t('back')}
        </Link>
        <h1 className="text-2xl font-semibold break-words">{t('title', { name: request.name })}</h1>
        <RequestStatus request={request} />
      </div>
      <RequestDetails request={request} />
      <RequestSteps request={request} userId={user?.id} />
    </div>
  );
}
