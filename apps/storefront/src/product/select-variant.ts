import type { ProductVariant } from '@shop/contracts';

/** The query parameter that picks a variant on the product page: `?variant=<id>`. */
export const VARIANT_PARAM = 'variant';

/**
 * The variant to show: the one named in `?variant=`, otherwise the first that is in stock,
 * otherwise the first. An unknown ID (a variant removed since the link was shared) falls back
 * the same way instead of failing. The API always returns at least one variant.
 */
export function selectVariant<V extends Pick<ProductVariant, 'id' | 'inStock'>>(
  variants: readonly V[],
  requestedId: string | null,
): V {
  const selected =
    variants.find((variant) => variant.id === requestedId) ??
    variants.find((variant) => variant.inStock) ??
    variants[0];
  if (selected === undefined) throw new RangeError('A product has at least one variant');
  return selected;
}
