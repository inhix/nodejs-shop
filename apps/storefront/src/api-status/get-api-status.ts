import type { ApiClient } from '@shop/api-client';
import { readinessProblemSchema, readinessSchema } from '@shop/contracts';

/**
 * - `degraded`: the API serves without Redis.
 * - `database-down`: the API answers, but reports Postgres as down (503), so it cannot serve.
 * - `unavailable`: no usable answer (unreachable, timeout, or any other error).
 */
export type ApiStatus = 'ok' | 'degraded' | 'database-down' | 'unavailable';

/**
 * Asks the API's readiness probe. Both answers are parsed with the contract's schemas: a body of
 * another shape (a newer API, a proxy's error page) is `unavailable`, never a guess (#128, F8).
 */
export async function getApiStatus(client: ApiClient, timeoutMs = 2_000): Promise<ApiStatus> {
  try {
    const { data, error, response } = await client.GET('/health/ready', {
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    if (response.ok) {
      const ready = readinessSchema.safeParse(data);
      return ready.success ? ready.data.status : 'unavailable';
    }
    // Only the 503 response carries readiness checks (see the contract); other errors do not.
    const problem = readinessProblemSchema.safeParse(error);
    return response.status === 503 && problem.success && problem.data.checks.postgres === 'down'
      ? 'database-down'
      : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
