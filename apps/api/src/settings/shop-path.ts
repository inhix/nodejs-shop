import { LOCALES } from '@shop/contracts';

const LANGUAGE = new RegExp(`^/(?:${LOCALES.join('|')})(?=/|$)`);

/**
 * The page of the shop an administrator typed or pasted, as a path without its language: visitors
 * stay in their own. `undefined` for anything that is not on the shop's address.
 */
export function shopPath(typed: string, shopUrl: string | undefined): string | undefined {
  if (!/^(?:\/|https?:\/\/)/i.test(typed)) return undefined;
  // Only paths while the shop's address is not set.
  const base = shopUrl ?? 'http://shop.invalid';
  if (!URL.canParse(typed, base)) return undefined;
  const url = new URL(typed, base);
  if (url.origin !== new URL(base).origin || url.username !== '') return undefined;
  const path = url.pathname.replace(LANGUAGE, '') || '/';
  // `//another.site` as a link would leave the shop.
  return path.startsWith('//') ? undefined : `${path}${url.search}${url.hash}`;
}
