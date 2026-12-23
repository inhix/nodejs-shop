/**
 * GETs one of the storefront's own route handlers from the browser, for searches that run while
 * a customer types; `null` when it failed. The handler checked the API's answer against the
 * contract, so it is not checked again here.
 */
export async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T | null> {
  try {
    const response = await fetch(path, { signal, headers: { accept: 'application/json' } });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}
