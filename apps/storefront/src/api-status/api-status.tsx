import { Alert, AlertTitle } from '@shop/ui';
import { CircleCheck, CircleX, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { getTranslations } from 'next-intl/server';

import { getApiClient } from '../api-client';
import { getApiStatus } from './get-api-status';
import type { ApiStatus as Status } from './get-api-status';

const ICONS: Record<Status, LucideIcon> = {
  ok: CircleCheck,
  degraded: TriangleAlert,
  'database-down': CircleX,
  unavailable: CircleX,
};

/**
 * Server component: renders on each request (it reads the request's headers), so the build
 * never needs a running API.
 */
export async function ApiStatus() {
  const status = await getApiStatus(await getApiClient());
  const t = await getTranslations('ApiStatus');
  const Icon = ICONS[status];
  return (
    <Alert
      variant={status === 'ok' || status === 'degraded' ? 'default' : 'destructive'}
      data-status={status}
    >
      <Icon aria-hidden />
      <AlertTitle>{t(status)}</AlertTitle>
    </Alert>
  );
}
