import 'server-only';
import {
  assistantQuestionSchema,
  productTextRequestSchema,
  sendRequestSchema,
} from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import { problem } from '@shop/next-session/route-answer';
import { assertSameOrigin, CrossOriginRequestError } from '@shop/next-session/same-origin';
import type { z } from 'zod';

import { getApiClient } from '../api-client';

/** Passes the question to the API and its answer to the browser, piece by piece (#549). */
export function askAssistant(request: Request): Promise<Response> {
  return passOn(request, assistantQuestionSchema, async (body) => {
    const client = await getApiClient();
    const { data, error, response } = await client.POST('/admin/assistant/questions', {
      body,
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
  });
}

/** Passes a checked request on to the API, which sends it to the developer (ADR 0039). */
export function sendRequestToDeveloper(request: Request): Promise<Response> {
  return passOn(request, sendRequestSchema, async (body) => {
    const client = await getApiClient();
    const { data, error, response } = await client.POST('/admin/assistant/requests', { body });
    if (data === undefined) return problem(response.status, toApiError(error, response).code);
    return Response.json(data, { status: 201, headers: { 'cache-control': 'no-store' } });
  });
}

/** Asks the API for a product text and answers with the suggestion (#563). */
export function suggestProductText(request: Request): Promise<Response> {
  return passOn(request, productTextRequestSchema, async (body) => {
    const client = await getApiClient();
    const { data, error, response } = await client.POST('/admin/assistant/product-texts', {
      body,
      signal: request.signal,
    });
    if (data === undefined) return problem(response.status, toApiError(error, response).code);
    return Response.json(data, { headers: { 'cache-control': 'no-store' } });
  });
}

/** Only from our own pages, and only what the contract allows. */
async function passOn<T>(
  request: Request,
  schema: z.ZodType<T>,
  send: (body: T) => Promise<Response>,
): Promise<Response> {
  try {
    assertSameOrigin(request);
  } catch (error) {
    if (error instanceof CrossOriginRequestError) return problem(error.status, 'cross_origin');
    throw error;
  }
  const body = schema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(400, 'validation_failed');
  try {
    return await send(body.data);
  } catch (thrown) {
    return problem(503, toApiError(thrown).code);
  }
}
