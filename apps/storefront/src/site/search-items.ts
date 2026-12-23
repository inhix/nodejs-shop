import { MAX_SUGGESTED_CATEGORIES } from '@shop/contracts';
import type { ProductSummary, StoreCategory, StoreSuggestions } from '@shop/contracts';

import { homeCategories } from '../home/home-categories';

/** One row of the search panel (#351). */
export type SearchItem =
  | { kind: 'search'; query: string }
  | { kind: 'recent'; query: string }
  | { kind: 'category'; category: StoreCategory }
  | { kind: 'product'; product: ProductSummary }
  | { kind: 'catalog' };

/** The API's suggestions and the text they were for. */
export interface Suggested extends StoreSuggestions {
  term: string;
}

/** Tells a row from the others, so the highlight stays on it when rows arrive around it. */
export function itemKey(item: SearchItem): string {
  switch (item.kind) {
    case 'recent':
      return `recent:${item.query}`;
    case 'category':
      return `category:${item.category.id}`;
    case 'product':
      return `product:${item.product.id}`;
    case 'search':
    case 'catalog':
      return item.kind;
  }
}

const lower = (text: string) => text.toLocaleLowerCase('uk');
const contains = (text: string, part: string) => lower(text).includes(lower(part));

/** The suggestions, if they were for this text or for the start of it. */
export function fittingSuggestions(text: string, suggested: Suggested | null): Suggested | null {
  return suggested !== null && lower(text.trim()).startsWith(lower(suggested.term))
    ? suggested
    : null;
}

/**
 * The panel's rows, in order. Before typing: the recent searches, the categories as the home page
 * lists them (#395, decision 10) and the whole catalog. While typing: a search for the text
 * first, then the recent searches that contain it and the API's suggestions. Until those arrive,
 * or without them, the categories already loaded whose name contains the text.
 */
export function searchItems(
  text: string,
  recent: readonly string[],
  categories: readonly StoreCategory[],
  suggested: Suggested | null,
): SearchItem[] {
  const term = text.trim();
  const categoryItems = (list: readonly StoreCategory[]): SearchItem[] =>
    list.map((category) => ({ kind: 'category', category }));

  if (term === '') {
    return [
      ...recent.map((query): SearchItem => ({ kind: 'recent', query })),
      ...categoryItems(homeCategories(categories)),
      { kind: 'catalog' },
    ];
  }
  const fitting = fittingSuggestions(term, suggested);
  return [
    { kind: 'search', query: term },
    ...recent
      .filter((query) => contains(query, term) && query.trim() !== term)
      .map((query): SearchItem => ({ kind: 'recent', query })),
    ...categoryItems(fitting?.categories ?? loadedMatches(term, categories)),
    ...(fitting?.products ?? []).map((product): SearchItem => ({ kind: 'product', product })),
  ];
}

/** Fabric first, never an empty category: as the API answers. */
function loadedMatches(term: string, categories: readonly StoreCategory[]): StoreCategory[] {
  const order = (category: StoreCategory) => (category.measure === 'length' ? 0 : 1);
  return categories
    .filter((category) => category.productCount > 0 && contains(category.name, term))
    .sort((a, b) => order(a) - order(b) || a.sortOrder - b.sortOrder)
    .slice(0, MAX_SUGGESTED_CATEGORIES);
}
