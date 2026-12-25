import type { ProductSummary } from '@shop/contracts';

/** The hero's newest products (#353). */
export const HERO_NEWEST = 6;

/** The grid under the categories. */
export const HOME_GRID = 8;

/** With fewer popular fabrics the grid shows newer products instead (#408, decision 6). */
export const MIN_POPULAR = 4;

export interface HomeFabrics {
  readonly hero: ProductSummary[];
  readonly grid: {
    /** Its heading: "Популярні тканини" or "Більше тканин". Never a mix of the two. */
    readonly title: 'popular' | 'more';
    readonly products: ProductSummary[];
  };
}

/** What the home page shows from the newest products and the popular fabrics, none twice. */
export function homeFabrics(
  newest: readonly ProductSummary[],
  popular: readonly ProductSummary[],
): HomeFabrics {
  const hero = newest.slice(0, HERO_NEWEST);
  const inHero = new Set(hero.map((product) => product.id));
  const bought = popular.filter((product) => !inHero.has(product.id));
  return {
    hero,
    grid:
      bought.length >= MIN_POPULAR
        ? { title: 'popular', products: bought.slice(0, HOME_GRID) }
        : { title: 'more', products: moreFabrics(newest) },
  };
}

/** "Більше тканин" promises fabric (sold by length), so other new products stay out (#432, Q10). */
function moreFabrics(newest: readonly ProductSummary[]): ProductSummary[] {
  return newest
    .slice(HERO_NEWEST)
    .filter((product) => product.measure === 'length')
    .slice(0, HOME_GRID);
}
