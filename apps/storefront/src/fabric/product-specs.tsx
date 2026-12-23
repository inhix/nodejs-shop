import type { ProductDetails } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import type { SpecKey } from './fabric-text';
import { compositionText, MAX_SIDE_SPECS, specKeys, specRowCount } from './fabric-text';
import { SpecRows } from './spec-rows';

/**
 * A product's details as a list (#381): Склад, Ширина, Щільність, Візерунок, Догляд, each only
 * when it is set. Nothing when the product has none. The page places it (#383): beside the
 * gallery under the purchase area from 1000 px, else under both columns; a list longer than
 * `MAX_SIDE_SPECS` is set in two columns there.
 */
export function ProductSpecs({ details }: { details: ProductDetails | null }) {
  const t = useTranslations('Fabric');
  const keys = specKeys(details);
  if (details === null || specRowCount(details) === 0) return null;
  const value = (key: SpecKey): string => {
    switch (key) {
      case 'composition':
        return compositionText(details.composition, (fibre) => t(`fibre.${fibre}`));
      case 'width':
        return t('widthValue', { width: details.widthCm ?? 0 });
      case 'density':
        return t('densityValue', { density: details.densityGsm ?? 0 });
      case 'pattern':
        return details.pattern === null ? '' : t(`pattern.${details.pattern}`);
      case 'care':
        return details.care ?? '';
    }
  };
  return (
    <section aria-labelledby="product-specs" className="flex flex-col gap-3">
      <h2 id="product-specs" className="text-2xl font-semibold">
        {t('specs.title')}
      </h2>
      <SpecRows
        rows={[
          ...keys.map((key) => ({ key, label: t(`specs.${key}`), value: value(key) })),
          // The product's extra rows, after the typed ones (#385).
          ...details.extra.map((row, index) => ({
            key: `extra-${String(index)}`,
            label: row.label,
            value: row.value,
          })),
        ]}
        fold={MAX_SIDE_SPECS}
        twoColumns={specRowCount(details) > MAX_SIDE_SPECS}
      />
    </section>
  );
}
