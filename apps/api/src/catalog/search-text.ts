import { MAX_POPULAR_SEARCH_LENGTH } from '@shop/contracts';

/** An order number has 6 digits, a phone at least 9: from this many, a search is not kept. */
const PRIVATE_DIGITS = 6;

/**
 * One spelling per search: "  ЛЬОН  білий" and "льон білий" are the same one, and so are `м'яка`,
 * `м’яка` and `мʼяка`, as `shop_unaccent` makes them when searching.
 */
export function searchKey(q: string): string {
  return q
    .normalize('NFC')
    .trim()
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/[\u2019\u02BC]/g, "'")
    .toLocaleLowerCase('uk');
}

/**
 * The text a search is counted under, or `null` when it must not be kept (ADR 0035): it could
 * hold an email, a link, a phone or an order number, or is too short or long to suggest.
 */
export function countableSearch(q: string): string | null {
  const text = searchKey(q);
  if (text.length < 2 || text.length > MAX_POPULAR_SEARCH_LENGTH) return null;
  if (!/\p{L}/u.test(text) || /@|:\/\/|www\./.test(text)) return null;
  if ((text.match(/\p{Nd}/gu) ?? []).length >= PRIVATE_DIGITS) return null;
  return text;
}
