import 'server-only';
import { detailsTemplateListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';

import { getApiClient } from '../api-client';

export async function loadTemplates() {
  const client = await getApiClient();
  return load(detailsTemplateListSchema, () => client.GET('/admin/details-templates'));
}
