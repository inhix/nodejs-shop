import 'server-only';
import { problemDetailsSchema } from '@shop/contracts';

/** The API's answer to a bearer token it no longer accepts (docs/api-conventions.md, Access). */
export const SESSION_EXPIRED_CODE = 'session_expired';

/**
 * The `fetch` the API client uses: it sends the session as `Authorization: Bearer <token>` and,
 * when the API answers 401 `session_expired`, calls `onExpired` and repeats the request once
 * as a guest, as the API conventions ask.
 *
 * Repeating is safe: the API's session guard refuses a stale token before any handler runs, so
 * the first attempt changed nothing. The guest copy is cloned before the first attempt reads
 * the body, so the same bytes and headers (an `Idempotency-Key` too) go out again.
 *
 * A wrapped `fetch` rather than openapi-fetch middleware: middleware sees the request only
 * after `fetch` has consumed its body, so it could not send it again.
 */
export function sessionFetch(
  token: string | undefined,
  onExpired: () => Promise<void>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (token === undefined) return fetch(request);
    const guest = request.clone();
    request.headers.set('authorization', `Bearer ${token}`);
    const response = await fetch(request);
    if (!(await isSessionExpired(response))) {
      await guest.body?.cancel();
      return response;
    }
    await response.body?.cancel();
    await onExpired();
    return fetch(guest);
  };
}

async function isSessionExpired(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  // A clone, so the caller can still read a 401 that is not this one.
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return problemDetailsSchema.safeParse(body).data?.code === SESSION_EXPIRED_CODE;
}
