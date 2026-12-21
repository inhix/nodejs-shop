import type { z } from 'zod';

import type { ApiError } from './api-error.js';
import { toApiError, UNKNOWN_ERROR_CODE } from './api-error.js';

export type Loaded<T> = { ok: true; data: T } | { ok: false; error: ApiError };

/**
 * Runs one API call. The answer is parsed with the contract's schema: another shape is an
 * error, never a guess. Callers create the client outside: `getApiClient()` reads the request's
 * headers, and Next.js must see that, not have it caught here.
 */
export async function load<T>(
  schema: z.ZodType<T>,
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
): Promise<Loaded<T>> {
  try {
    const { data, error, response } = await call();
    if (!response.ok) return { ok: false, error: toApiError(error, response) };
    const parsed = schema.safeParse(data);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, error: { status: response.status, code: UNKNOWN_ERROR_CODE } };
  } catch (thrown) {
    return { ok: false, error: toApiError(thrown) };
  }
}
