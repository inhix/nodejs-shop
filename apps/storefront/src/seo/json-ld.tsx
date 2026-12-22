import { serializeJsonLd } from '../product/product-json-ld';

/**
 * Structured data in a page (#338), escaped by `serializeJsonLd` so catalog text can never close
 * the element. The type is not JavaScript: nothing executes it.
 */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
