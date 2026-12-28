'use client';

import { PATTERNS } from '@shop/contracts';
import type { DetailsTemplate } from '@shop/contracts';
import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { Fragment, useRef, useState } from 'react';

import { InLanguage, Original } from '../staff/language-tabs';
import { fieldIn, TRANSLATIONS } from '../staff/languages';
import { SelectField } from '../staff/select-field';
import { CompositionField } from './composition-field';
import { withFields } from './details-fill';
import { DetailsTools } from './details-tools';
import { ExtraRowsField } from './extra-rows-field';
import { typedIn } from './form-input';
import { DETAIL_FIELDS } from './product-details-input';
import type { ProductField } from './product-form-state';

interface DetailsFieldsProps {
  productId: string;
  templates: readonly DetailsTemplate[];
  /** The template a new product was started with: its fields are in the form at once (#719). */
  startWith: DetailsTemplate | undefined;
  /** The form's last answer, a new object each time: `values` are then what was saved or typed. */
  answer: object;
  /** Width, density and samples are for fabric sold by length only (ADR 0033, ADR 0034). */
  byLength: boolean;
  values: Readonly<Record<ProductField, string>>;
  field: (name: ProductField) => { name: string; label: string; error: string | undefined };
}

/** What the fabric is, as customers filter by it and read it (#456). */
export function DetailsFields({
  productId,
  templates,
  startWith,
  answer,
  byLength,
  values: given,
  field,
}: DetailsFieldsProps) {
  const t = useTranslations('ProductForm');
  const tFabric = useTranslations('Fabric');
  const section = useRef<HTMLElement>(null);
  /**
   * What a template or another product put in the form, until the form's next answer. Not until the
   * product changes: a colleague's change must not take away what is being typed.
   */
  const [filled, setFilled] = useState(() => ({
    round: 0,
    answer,
    values: startWith === undefined ? undefined : withFields(given, startWith.fields).values,
  }));
  const fresh = filled.answer === answer;
  const values = { ...given, ...(fresh && filled.values) };
  const number = { inputMode: 'numeric', maxLength: 4, autoComplete: 'off' } as const;
  return (
    <section
      ref={section}
      aria-labelledby="product-details"
      className="flex flex-col gap-4 border-t pt-6"
    >
      <h2 id="product-details" className="text-lg font-semibold">
        {t('detailsTitle')}
      </h2>
      <DetailsTools
        productId={productId}
        templates={templates}
        read={() => {
          const form = section.current?.closest('form');
          return form == null ? values : typedIn(new FormData(form), DETAIL_FIELDS);
        }}
        onFill={(next) => {
          setFilled({ round: filled.round + 1, answer, values: next });
        }}
      />
      {/* A new key draws the fields again with the new values, which they take only at first. */}
      <Fragment key={fresh ? filled.round : 'answered'}>
        <CompositionField value={values.composition} error={field('composition').error} />
        {byLength && (
          <div className="grid grid-cols-2 gap-4">
            <FormField {...field('widthCm')} {...number} defaultValue={values.widthCm} />
            <FormField {...field('densityGsm')} {...number} defaultValue={values.densityGsm} />
          </div>
        )}
        <SelectField
          {...field('pattern')}
          value={values.pattern}
          options={[
            { value: '', label: t('notSet') },
            ...PATTERNS.map((pattern) => ({
              value: pattern,
              label: tFabric(`pattern.${pattern}`),
            })),
          ]}
        />
        <InLanguage language="uk">
          <FormField
            {...field('careUk')}
            lang="uk"
            defaultValue={values.careUk}
            maxLength={200}
            autoComplete="off"
            placeholder={t('carePlaceholder')}
          />
        </InLanguage>
        {TRANSLATIONS.map((language) => (
          <InLanguage key={language} language={language}>
            <FormField
              {...field(fieldIn(language, 'care'))}
              defaultValue={values[fieldIn(language, 'care')]}
              maxLength={200}
              autoComplete="off"
              lang={language}
            />
            <Original name="care" />
          </InLanguage>
        ))}
        <ExtraRowsField value={values.extra} error={field('extra').error} />
      </Fragment>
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
