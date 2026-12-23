import type { ProductDetails } from '@shop/contracts';
import { cn } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { SpecKey } from './fabric-text';
import { compositionText, MAX_SIDE_SPECS, specKeys, specRowCount } from './fabric-text';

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
      <dl
        className={cn(
          'border-t border-foreground text-[0.9375rem]',
          specRowCount(details) > MAX_SIDE_SPECS && 'md:columns-2 md:gap-x-12',
        )}
      >
        {keys.map((key) => (
          <div key={key} className="flex break-inside-avoid justify-between gap-6 border-b py-3">
            <dt className="font-semibold">{t(`specs.${key}`)}</dt>
            <dd className="text-right text-muted-foreground">{value(key)}</dd>
          </div>
        ))}
        {/* The product's extra rows, after the typed ones (#385). */}
        {details.extra.map((row, index) => (
          <div
            key={`extra-${String(index)}`}
            className="flex break-inside-avoid justify-between gap-6 border-b py-3"
          >
            <dt className="font-semibold">{row.label}</dt>
            <dd className="text-right text-muted-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
