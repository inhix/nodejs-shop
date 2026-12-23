import type { ColorFamily, CompositionPart, Fibre, ProductDetails } from '@shop/contracts';

/**
 * Fabric details as the storefront writes them (ADR 0033, #381). Pure, so the catalog's cards,
 * its filters and the product page write them the same way.
 */

/** "100% бавовна", "55% льон, 45% бавовна": shares as the API sorted them, largest first. */
export function compositionText(
  parts: readonly CompositionPart[],
  fibre: (fibre: Fibre) => string,
): string {
  return parts.map((part) => `${String(part.percent)}% ${fibre(part.fibre)}`).join(', ');
}

/** A card's details line, E1: "100% бавовна · 220 см"; `null` when there is neither. */
export function cardDetails(
  product: { composition: readonly CompositionPart[]; widthCm: number | null },
  text: { fibre: (fibre: Fibre) => string; width: (widthCm: number) => string },
): string | null {
  const parts = [
    product.composition.length === 0 ? null : compositionText(product.composition, text.fibre),
    product.widthCm === null ? null : text.width(product.widthCm),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}

/** The colour filter's circles (E1): one shade per family. */
export const COLOR_FAMILY_SHADES: Readonly<Record<ColorFamily, string>> = {
  white: '#ffffff',
  beige: '#d9c7a3',
  yellow: '#e8c33f',
  orange: '#df7a32',
  red: '#b3262d',
  pink: '#e3a0b4',
  purple: '#6e4a8e',
  blue: '#26408b',
  light_blue: '#8fc1e3',
  green: '#3d7a4a',
  grey: '#9a9a98',
  black: '#1f1f1f',
};

/** A card shows this many colour squares, then "+N" (E1). */
export const MAX_CARD_SWATCHES = 5;

/**
 * Which options a filter group shows (#376, decision 7): those with products, and those ticked
 * even at 0, so a tick can always be undone where it was made.
 */
export function visibleOptions<T extends string>(
  options: readonly { value: T; count: number }[],
  ticked: readonly string[],
): { value: T; count: number }[] {
  return options.filter((option) => option.count > 0 || ticked.includes(option.value));
}

/**
 * Whether the fabric filters belong on a listing (owner, #381): only when every product of the
 * category or search is fabric sold by length, as shops set filters per category. Judged before
 * any filter, so the groups never come and go as the customer ticks.
 */
export function isFabricListing(measure: readonly { value: string; count: number }[]): boolean {
  const count = (value: string) => measure.find((option) => option.value === value)?.count ?? 0;
  return count('length') > 0 && count('piece') === 0;
}

/** The spec rows a product has, in the list's order; only the details that are set. */
export const SPEC_KEYS = ['composition', 'width', 'density', 'pattern', 'care'] as const;

export type SpecKey = (typeof SPEC_KEYS)[number];

export function specKeys(details: ProductDetails | null): SpecKey[] {
  if (details === null) return [];
  const present: Record<SpecKey, boolean> = {
    composition: details.composition.length > 0,
    width: details.widthCm !== null,
    density: details.densityGsm !== null,
    pattern: details.pattern !== null,
    care: details.care !== null,
  };
  return SPEC_KEYS.filter((key) => present[key]);
}

/** All of a product's spec rows: the typed ones, then its extra rows (#385). */
export function specRowCount(details: ProductDetails | null): number {
  return specKeys(details).length + (details?.extra.length ?? 0);
}

/**
 * Up to this many rows the specs sit in the product page's right column from 1000 px; a longer
 * list goes under both columns at full width, in two columns (owner, #383).
 */
export const MAX_SIDE_SPECS = 6;

/** The line under a product's name (#383): "55% льон, 45% бавовна · 150 см · 170 г/м²". */
export function keyFacts(
  details: ProductDetails | null,
  text: {
    fibre: (fibre: Fibre) => string;
    width: (widthCm: number) => string;
    density: (densityGsm: number) => string;
  },
): string | null {
  if (details === null) return null;
  const parts = [
    details.composition.length === 0 ? null : compositionText(details.composition, text.fibre),
    details.widthCm === null ? null : text.width(details.widthCm),
    details.densityGsm === null ? null : text.density(details.densityGsm),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}
