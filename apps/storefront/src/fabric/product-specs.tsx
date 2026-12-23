import type { ProductDetails } from '@shop/contracts';
import { useTranslations } from 'next-intl';

import { compositionText } from './fabric-text';

/**
 * A product's details as a list (#381): Склад, Ширина, Щільність, Візерунок, Догляд, each only
 * when it is set. Nothing when the product has none. The product page redesign may move it.
 */
export function ProductSpecs({ details }: { details: ProductDetails | null }) {
  const t = useTranslations('Fabric');
  if (details === null) return null;
  const rows = [
    details.composition.length === 0
      ? null
      : ([
          'composition',
          compositionText(details.composition, (fibre) => t(`fibre.${fibre}`)),
        ] as const),
    details.widthCm === null
      ? null
      : (['width', t('widthValue', { width: details.widthCm })] as const),
    details.densityGsm === null
      ? null
      : (['density', t('densityValue', { density: details.densityGsm })] as const),
    details.pattern === null ? null : (['pattern', t(`pattern.${details.pattern}`)] as const),
    details.care === null ? null : (['care', details.care] as const),
  ].filter((row) => row !== null);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="product-specs" className="flex flex-col gap-3">
      <h2 id="product-specs" className="text-xl font-semibold">
        {t('specs.title')}
      </h2>
      <dl className="flex flex-col border-t border-foreground text-sm">
        {rows.map(([key, value]) => (
          <div key={key} className="flex justify-between gap-6 border-b py-3">
            <dt className="font-semibold">{t(`specs.${key}`)}</dt>
            <dd className="text-right text-muted-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
