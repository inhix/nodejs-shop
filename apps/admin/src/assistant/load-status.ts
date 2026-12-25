import 'server-only';
import { assistantStatusSchema } from '@shop/contracts';
import type { AssistantStatus } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';

/**
 * Whether the shop has the helper. Without an answer from the API: no helper, no error. Asked once
 * per request: the frame and the product form both need it.
 */
export const loadAssistantStatus = cache(async (): Promise<AssistantStatus> => {
  const client = await getApiClient();
  const status = await load(assistantStatusSchema, () => client.GET('/admin/assistant'));
  return status.ok ? status.data : { available: false, requests: false };
});
