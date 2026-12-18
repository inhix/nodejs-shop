import { getApiClient } from '../api-client';
import { getApiStatus } from './get-api-status';
import type { ApiStatus as Status } from './get-api-status';

const LABELS: Record<Status, string> = {
  ok: 'API працює',
  degraded: 'API працює з обмеженнями',
  'database-down': 'API працює, але база даних недоступна',
  unavailable: 'API недоступний',
};

/**
 * Server component: renders on each request (it reads the request's headers), so the build
 * never needs a running API.
 */
export async function ApiStatus() {
  const status = await getApiStatus(await getApiClient());
  return (
    <p className="text-sm text-neutral-600" data-status={status}>
      {LABELS[status]}
    </p>
  );
}
