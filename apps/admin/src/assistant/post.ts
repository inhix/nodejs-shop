/** Sends JSON to one of this app's own routes. */
export function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ?? null,
    // An ended session answers with the sign-in page, which is no answer.
    redirect: 'manual',
  });
}
