'use client';

import type { DetailsTemplate } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { CategoryOptions } from '../categories/category-options';
import type { CategoryOption } from '../categories/category-tree';
import { SelectField } from '../staff/select-field';
import { keepingTyped } from '../staff/lost-answer';
import { typedIn } from './form-input';
import { FormResult } from './form-result';
import { createProduct } from './product-form-actions';
import { NEW_PRODUCT_FIELDS } from './product-form-state';
import type { NewProductField, NewProductState } from './product-form-state';
import { SlugField } from './slug-field';

const send = keepingTyped<NewProductState>(createProduct, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, NEW_PRODUCT_FIELDS),
}));

interface NewProductFormProps {
  categories: readonly CategoryOption[];
  /** The category it starts with. */
  categoryId: string | undefined;
  templates: readonly DetailsTemplate[];
}

/** Only what the shop needs to keep a draft (#455); everything else is set on its page. */
export function NewProductForm({ categories, categoryId = '', templates }: NewProductFormProps) {
  const t = useTranslations('ProductForm');
  const [state, run, pending] = useActionState(send, {});
  const { typed } = state;
  const field = (name: NewProductField) => {
    const error = state.errors?.[name];
    return { name, error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  return (
    <form action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      <FormResult
        state={state}
        problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
      />
      {/* Saving resets the form when it is done: what was changed meanwhile would be lost. */}
      <fieldset disabled={pending} className="contents">
        <FormField
          {...field('nameUk')}
          label={t('nameUk')}
          defaultValue={typed?.nameUk}
          maxLength={200}
          autoComplete="off"
          required
        />
        <SelectField
          {...field('categoryId')}
          label={t('categoryId')}
          value={typed?.categoryId ?? categoryId}
        >
          <option value="">{t('choose')}</option>
          <CategoryOptions options={categories} />
        </SelectField>
        <SelectField {...field('measure')} label={t('measure')} value={typed?.measure}>
          <option value="">{t('choose')}</option>
          <option value="length">{t('measures.length')}</option>
          <option value="piece">{t('measures.piece')}</option>
        </SelectField>
        <FormField
          {...field('sku')}
          label={t('sku')}
          hint={t('skuHint')}
          defaultValue={typed?.sku}
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <FormField
          {...field('price')}
          label={t('price')}
          hint={t('priceHint')}
          defaultValue={typed?.price}
          inputMode="decimal"
          maxLength={20}
          autoComplete="off"
          required
        />
        {templates.length > 0 && (
          <SelectField
            {...field('template')}
            label={t('template')}
            hint={t('templateHint')}
            value={typed?.template}
          >
            <option value="">{t('noTemplate')}</option>
            {templates.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </SelectField>
        )}
        <SlugField value={typed?.slug ?? ''} error={field('slug').error} />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('create')}
        </Button>
      </fieldset>
    </form>
  );
}
