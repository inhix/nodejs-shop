import type { Category } from '@shop/contracts';

/** One row of the search panel (#351). */
export type SearchItem =
  | { kind: 'search'; query: string }
  | { kind: 'recent'; query: string }
  | { kind: 'category'; slug: string; name: string }
  | { kind: 'catalog' };

const contains = (text: string, part: string) =>
  text.toLocaleLowerCase('uk').includes(part.toLocaleLowerCase('uk'));

/**
 * The panel's rows, in order. Before typing: the recent searches, the top-level categories and
 * the whole catalog. While typing (decision 1): a search for the text first, then the recent
 * searches and top-level categories that contain it, all filtered here without a request.
 * Suggestions from the API come later (#344).
 */
export function searchItems(
  text: string,
  recent: readonly string[],
  categories: readonly Category[],
): SearchItem[] {
  const term = text.trim();
  const topLevel = categories
    .filter((category) => category.parentId === null)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const categoryItems = (list: readonly Category[]): SearchItem[] =>
    list.map((category) => ({ kind: 'category', slug: category.slug, name: category.name }));

  if (term === '') {
    return [
      ...recent.map((query): SearchItem => ({ kind: 'recent', query })),
      ...categoryItems(topLevel),
      { kind: 'catalog' },
    ];
  }
  return [
    { kind: 'search', query: term },
    ...recent
      .filter((query) => contains(query, term) && query.trim() !== term)
      .map((query): SearchItem => ({ kind: 'recent', query })),
    ...categoryItems(topLevel.filter((category) => contains(category.name, term))),
  ];
}
