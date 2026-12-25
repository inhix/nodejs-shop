import 'server-only';
import { assistantStatusSchema } from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';

import { getApiClient } from '../api-client';
import { AssistantPanel } from './assistant-panel';

/** The helper, where the shop has one. Without an answer from the API: no helper, no error. */
export async function Assistant({ role }: { role: Role }) {
  const client = await getApiClient();
  const status = await load(assistantStatusSchema, () => client.GET('/admin/assistant'));
  if (!status.ok || !status.data.available) return null;
  return <AssistantPanel role={role} requests={status.data.requests} />;
}
