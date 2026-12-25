import 'server-only';
import { assistantQuestionSchema } from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import { problem } from '@shop/next-session/route-answer';
import { assertSameOrigin, CrossOriginRequestError } from '@shop/next-session/same-origin';

import { getApiClient } from '../api-client';

/** Passes the question to the API and its answer to the browser, piece by piece (#549). */
export async function askAssistant(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
  } catch (error) {
    if (error instanceof CrossOriginRequestError) return problem(error.status, 'cross_origin');
    throw error;
  }
  const question = assistantQuestionSchema.safeParse(await request.json().catch(() => undefined));
  if (!question.success) return problem(400, 'validation_failed');
  try {
    const client = await getApiClient();
    const { data, error, response } = await client.POST('/admin/assistant/questions', {
      body: question.data,
      parseAs: 'stream',
      // Closing the page stops the answer, all the way to Claude.
      signal: request.signal,
    });
    if (!response.ok) return problem(response.status, toApiError(error, response).code);
    return new Response(data as ReadableStream<Uint8Array> | null, {
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        // `no-transform`: compressing would hold the pieces back.
        'cache-control': 'no-store, no-transform',
      },
    });
  } catch (thrown) {
    return problem(503, toApiError(thrown).code);
  }
}
