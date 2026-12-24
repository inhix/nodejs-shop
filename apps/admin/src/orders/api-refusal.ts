import { toApiError } from '@shop/next-session/api-error';

/** The API's code when it refused or did not answer; `null` when it did as asked. */
export async function refusalFrom(
  send: () => Promise<{ error?: unknown; response: Response }>,
): Promise<string | null> {
  try {
    const { error, response } = await send();
    return response.ok ? null : toApiError(error, response).code;
  } catch (thrown) {
    return toApiError(thrown).code;
  }
}
