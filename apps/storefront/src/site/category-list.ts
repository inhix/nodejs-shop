import 'server-only';
import { storeLocaleQuerySchema } from '@shop/contracts';

import { getPublicCategories } from '../seo/public-catalog';

/**
 * The categories for the header's menu and search (#349, decision 5): the browser asks for them
 * when the menu first opens, so the pages themselves never wait for the API and stay static or
 * cached. The list is the same for everyone, through the public client that keeps answers, so
 * shared caches may keep it for five minutes too.
 */
const CACHE_CONTROL = 'public, max-age=300';

/** `GET /api/categories?locale=uk|en`: every category, flat, in the API's `{ items }` shape. */
export async function listCategories(request: Request): Promise<Response> {
  const query = storeLocaleQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return problem(400, 'validation_error');
  const loaded = await getPublicCategories(query.data.locale);
  if (!loaded.ok) {
    // No answer is 503; an answer that broke the contract arrives as a 2xx and is the API's
    // fault, so 502, never a 2xx with an error.
    const status = loaded.error.status ?? 503;
    return problem(status >= 400 ? status : 502, loaded.error.code);
  }
  return Response.json({ items: loaded.data }, { headers: { 'cache-control': CACHE_CONTROL } });
}

/** Codes only, never the API's text: the page translates them. Never cached. */
function problem(status: number, code: string): Response {
  return Response.json({ code }, { status, headers: { 'cache-control': 'no-store' } });
}
