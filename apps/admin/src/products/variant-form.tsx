'use client';

import { COLOR_FAMILIES } from '@shop/contracts';
import type { AdminVariant, Measure } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { keepingTyped } from '@shop/next-session/lost-answer';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { typedIn } from './form-input';
import { FormResult } from './form-result';
import { OtherOptionsField } from './other-options-field';
import { SwatchField } from './swatch-field';
import { saveVariant } from './variant-actions';
import { VARIANT_FIELDS, variantFieldsOf } from './variant-input';
import type { VariantField, VariantFormState } from './variant-input';

const send = keepingTyped<VariantFormState>(saveVariant, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, VARIANT_FIELDS),
}));

interface VariantFormProps {
  productId: string;
  measure: Measure;
  /** The variant to change; a new one without it. */
  variant?: AdminVariant;
  /** Changes when a variant was added, to start the next one empty. */
  round?: number;
}

/** A variant's options, SKU, price, colour for the filter and, for fabric, its cuts (#465). */
export function VariantForm({ productId, measure, variant, round = 0 }: VariantFormProps) {
  const t = useTranslations('VariantForm');
  const tFabric = useTranslations('Fabric');
  const [state, run, pending] = useActionState(send, {});
  const form = useFirstInvalid(state, pending);
  const version = useSeen(variant?.version, state, pending);
  const now = variantFieldsOf(variant);
  const values = state.typed ?? now;
  const field = (name: VariantField) => {
    const error = state.errors?.[name];
    return { name, label: t(name), error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  const text = { autoComplete: 'off', maxLength: 100 } as const;
  const shown = (name: VariantField): string => {
    const family = COLOR_FAMILIES.find((known) => known === now[name]);
    return now[name] === ''
      ? t('nothing')
      : family === undefined
        ? now[name]
        : tFabric(`color.${family}`);
  };
  const families = COLOR_FAMILIES.map((family) => ({
    value: family,
    label: tFabric(`color.${family}`),
  }));
  return (
    <form ref={form} action={run} noValidate>
      {/* Saving resets the form when it is done: what was changed meanwhile would be lost. */}
      <fieldset disabled={pending} className="contents">
        {variant === undefined ? (
          <input type="hidden" name="productId" value={productId} />
        ) : (
          <>
            <input type="hidden" name="id" value={variant.id} />
            <input type="hidden" name="version" value={version} />
          </>
        )}
        <input type="hidden" name="measure" value={measure} />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <FormField
            {...field('color')}
            {...text}
            defaultValue={values.color}
            hint={t('colorHint')}
          />
          <FormField {...field('size')} {...text} defaultValue={values.size} hint={t('sizeHint')} />
          <OtherOptionsField value={values.other} error={field('other').error} />
          <FormField
            {...field('sku')}
            defaultValue={values.sku}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
          />
          <FormField
            {...field('price')}
            label={t(`prices.${measure}`)}
            defaultValue={values.price}
            inputMode="decimal"
            maxLength={20}
            autoComplete="off"
          />
          <fieldset className="grid items-start gap-4 border p-4 sm:col-span-2 sm:grid-cols-3">
            <legend className="px-1 font-medium">{t('sale')}</legend>
            <FormField
              {...field('salePrice')}
              label={t(`salePrices.${measure}`)}
              defaultValue={values.salePrice}
              inputMode="decimal"
              maxLength={20}
              autoComplete="off"
            />
            <FormField {...field('saleStartsOn')} type="date" defaultValue={values.saleStartsOn} />
            <FormField {...field('saleEndsOn')} type="date" defaultValue={values.saleEndsOn} />
            <p className="text-muted-foreground sm:col-span-3">{t('saleHint')}</p>
          </fieldset>
          {measure === 'length' && (
            <>
              <FormField
                {...field('minQuantity')}
                defaultValue={values.minQuantity}
                inputMode="decimal"
                maxLength={6}
                autoComplete="off"
              />
              <FormField
                {...field('quantityStep')}
                defaultValue={values.quantityStep}
                inputMode="decimal"
                maxLength={6}
                autoComplete="off"
              />
            </>
          )}
          <SelectField
            {...field('family')}
            value={values.family}
            options={[{ value: '', label: t('noFamily') }, ...families]}
          />
          <SelectField
            {...field('secondFamily')}
            value={values.secondFamily}
            options={[{ value: '', label: t('noFamily') }, ...families]}
          />
          <SwatchField key={round} value={values.swatchHex} error={field('swatchHex').error} />
        </div>
        <div className="mt-4 flex flex-col gap-4">
          <FormResult
            state={state}
            problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
          >
            {state.problem === 'stale_version' && (
              <>
                <p>{t('now')}</p>
                <dl className="mt-2 flex flex-col gap-1 text-foreground">
                  {VARIANT_FIELDS.filter(
                    (name) => name !== 'other' && now[name] !== values[name],
                  ).map((name) => (
                    <div key={name} className="flex gap-2">
                      <dt className="font-medium">
                        {name === 'price' ? t(`prices.${measure}`) : t(name)}:
                      </dt>
                      <dd className="break-words">{shown(name)}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </FormResult>
          <Button type="submit" className="h-10 self-start px-4">
            {pending ? t('working') : t(variant === undefined ? 'add' : 'save')}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
