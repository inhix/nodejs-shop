import type { ProductDetail, ProductVariant } from '@shop/contracts';
import { moneyToDecimal } from '@shop/ui';
import { plainRichText } from '@shop/ui/rich-text';

/**
 * An offer's price: a piece's price, or a fabric's price per metre, said to be for one metre
 * (UN/CEFACT unit code MTR) so search results show the unit (#374, decision 4).
 */
function offerPrice(variant: ProductVariant): Record<string, unknown> {
  if (variant.measure !== 'length' || variant.pricePerMetre === null) {
    return { price: moneyToDecimal(variant.price), priceCurrency: variant.price.currency };
  }
  const price = moneyToDecimal(variant.pricePerMetre);
  const priceCurrency = variant.pricePerMetre.currency;
  return {
    price,
    priceCurrency,
    priceSpecification: {
      '@type': 'UnitPriceSpecification',
      price,
      priceCurrency,
      referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'MTR' },
    },
  };
}

/**
 * schema.org `Product` for search engines: one `Offer` per variant, with the API's price as a
 * decimal string in hryvnias (from integer kopiykas, never a float) and its availability.
 */
export function productJsonLd(product: ProductDetail): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    ...(product.description === null ? {} : { description: plainRichText(product.description) }),
    ...(product.images.length === 0 ? {} : { image: product.images.map((image) => image.url) }),
    offers: product.variants.map((variant) => ({
      '@type': 'Offer',
      sku: variant.sku,
      ...offerPrice(variant),
      ...(variant.sale !== null && { priceValidUntil: variant.sale.endsOn }),
      availability: variant.inStock
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
    })),
  };
}

/**
 * JSON for an inline `<script type="application/ld+json">`. `<`, `>` and `&` are written as
 * `\u` escapes, which JSON readers decode back, so text from the catalog (`</script>`) can
 * never close the tag or open another one (the Next.js JSON-LD guide).
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}
