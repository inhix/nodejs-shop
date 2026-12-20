import type { ProductImage } from '@shop/contracts';

/**
 * The gallery's order for the selected variant: its own images first (for example the chosen
 * colour), then the rest, each group in the API's order (`sortOrder`, ADR 0015). A product
 * without variant images keeps the API's order, so its first image matches the catalog card.
 */
export function galleryImages<I extends Pick<ProductImage, 'variantId'>>(
  images: readonly I[],
  selectedVariantId: string,
): I[] {
  const own = images.filter((image) => image.variantId === selectedVariantId);
  const rest = images.filter((image) => image.variantId !== selectedVariantId);
  return [...own, ...rest];
}
