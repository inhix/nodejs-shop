import { isSafeHref } from '@shop/ui/rich-text';

/** What a typed address links to; `undefined` when it is not one a text may have. */
export function linkHref(typed: string): string | undefined {
  const address = typed.trim();
  if (address === '' || /\s/.test(address)) return undefined;
  if (isSafeHref(address)) return address;
  if (/^[^@/:]+@[^@/:]+\.[^@/:]+$/.test(address)) return `mailto:${address}`;
  // "shop.example/lon", as people write it.
  return /^[^/:@]+\.[^/:@.]{2,}(?::\d+)?(?:[/?#].*)?$/.test(address)
    ? `https://${address}`
    : undefined;
}
