import createClient from 'openapi-fetch';
import type { Client, ClientOptions } from 'openapi-fetch';

import type { components, paths } from './generated/schema.js';

export type { components, paths };
export {
  clientHeaders,
  clientIpHeaders,
  FORWARDED_FOR_HEADER,
  USER_AGENT_HEADER,
} from './client-ip.js';

/** A typed API client: paths, parameters, bodies and responses all come from the contracts. */
export function createApiClient(options: ClientOptions & { baseUrl: string }): Client<paths> {
  return createClient<paths>(options);
}

export type ApiClient = Client<paths>;
