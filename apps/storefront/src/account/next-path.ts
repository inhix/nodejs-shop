import { SHOP_LOCALES } from '@shop/contracts';
import { safeNextPath as safePath } from '@shop/next-session/next-path';

/** Pages that would send the customer straight back to a form they just completed. */
const FORM_PAGES = new Set(['/login', '/register']);

/**
 * Where to go after signing in (#314, decision 3): a path on this site without a locale prefix
 * (the redirect adds the page's language), or `null`.
 */
export function safeNextPath(value: unknown): string | null {
  return safePath(value, { formPages: FORM_PAGES, locales: SHOP_LOCALES });
}
