import 'server-only';
import { load } from '@shop/next-session/api-result';
import type { z } from 'zod';

/** Shared by the route handlers the browser asks while a customer types (ADR 0028, #395). */
const CACHE_CONTROL = 'private, max-age=300';

export function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams);
}

/** The API's answer, checked, which the visitor's own browser may keep for five minutes. */
export async function answer<T>(
  schema: z.ZodType<T>,
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
): Promise<Response> {
  const loaded = await load(schema, call);
  if (!loaded.ok) {
    // No answer is 503; an answer that broke the contract arrives as a 2xx and is the API's
    // fault, so 502, never a 2xx with an error.
    const status = loaded.error.status ?? 503;
    return problem(status >= 400 ? status : 502, loaded.error.code);
  }
  return Response.json(loaded.data, { headers: { 'cache-control': CACHE_CONTROL } });
}

/** Codes only, never the API's text: the page translates them. Never cached. */
export function problem(status: number, code: string): Response {
  return Response.json({ code }, { status, headers: { 'cache-control': 'no-store' } });
}
