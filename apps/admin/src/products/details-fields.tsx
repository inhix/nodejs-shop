import { PATTERNS } from '@shop/contracts';
import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { SelectField } from '../staff/select-field';
import { CompositionField } from './composition-field';
import { ExtraRowsField } from './extra-rows-field';
import type { ProductField } from './product-form-state';

interface DetailsFieldsProps {
  /** Width, density and samples are for fabric sold by length only (ADR 0033, ADR 0034). */
  byLength: boolean;
  values: Readonly<Record<ProductField, string>>;
  field: (name: ProductField) => { name: string; label: string; error: string | undefined };
}

/** What the fabric is, as customers filter by it and read it (#456). */
export function DetailsFields({ byLength, values, field }: DetailsFieldsProps) {
  const t = useTranslations('ProductForm');
  const tFabric = useTranslations('Fabric');
  const number = { inputMode: 'numeric', maxLength: 4, autoComplete: 'off' } as const;
  return (
    <section aria-labelledby="product-details" className="flex flex-col gap-4 border-t pt-6">
      <h2 id="product-details" className="text-lg font-semibold">
        {t('detailsTitle')}
      </h2>
      <CompositionField value={values.composition} error={field('composition').error} />
      {byLength && (
        <div className="grid grid-cols-2 gap-4">
          <FormField {...field('widthCm')} {...number} defaultValue={values.widthCm} />
          <FormField {...field('densityGsm')} {...number} defaultValue={values.densityGsm} />
        </div>
      )}
      <SelectField {...field('pattern')} value={values.pattern}>
        <option value="">{t('notSet')}</option>
        {PATTERNS.map((pattern) => (
          <option key={pattern} value={pattern}>
            {tFabric(`pattern.${pattern}`)}
          </option>
        ))}
      </SelectField>
      <FormField
        {...field('careUk')}
        defaultValue={values.careUk}
        maxLength={200}
        autoComplete="off"
        placeholder={t('carePlaceholder')}
      />
      <FormField
        {...field('careEn')}
        defaultValue={values.careEn}
        maxLength={200}
        autoComplete="off"
        lang="en"
      />
      <ExtraRowsField value={values.extra} error={field('extra').error} />
      {byLength && (
        <FormField
          {...field('samplePrice')}
          defaultValue={values.samplePrice}
          hint={t('samplePriceHint')}
          inputMode="decimal"
          maxLength={20}
          autoComplete="off"
        />
      )}
    </section>
  );
}
