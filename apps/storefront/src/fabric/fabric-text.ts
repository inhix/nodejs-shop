import type { ColorFamily, CompositionPart, Fibre } from '@shop/contracts';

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
