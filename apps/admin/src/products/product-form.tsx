'use client';

import { PRODUCT_STATUSES } from '@shop/contracts';
import type { AdminProduct, DetailsTemplate } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import type { ReactNode } from 'react';

import { CategoryOptions } from '../categories/category-options';
import type { CategoryOption } from '../categories/category-tree';
import { InLanguage, LanguageTabs, Original } from '../staff/language-tabs';
import { fieldIn, TRANSLATIONS } from '../staff/languages';
import { keepingTyped } from '../staff/lost-answer';
import { SelectField } from '../staff/select-field';
import { RichTextField } from '../staff/rich-text/rich-text-field';
import { SearchTextsFields } from '../staff/search-texts-fields';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { DetailsFields } from './details-fields';
import { EXTRA_LIST } from './extra-rows-field';
import { typedIn } from './form-input';
import { FormResult } from './form-result';
import { saveProduct } from './product-form-actions';
import { fieldsOf, PRODUCT_FIELDS } from './product-form-state';
import type { ProductField, ProductFormState } from './product-form-state';
import { ProductTextHelper } from './product-text-helper';
import { SlugField } from './slug-field';
import { useDetailsText } from './use-details-text';
import { StaffRichText } from '../staff/rich-text/staff-rich-text';

const send = keepingTyped<ProductFormState>(saveProduct, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, PRODUCT_FIELDS),
}));

interface ProductFormProps {
  product: AdminProduct;
  categories: readonly CategoryOption[];
  /** Whether the shop has the helper, which can suggest texts (#563). */
  canSuggest: boolean;
  templates: readonly DetailsTemplate[];
  startWith?: DetailsTemplate;
}

/** A product's texts, category, status, address (#455) and fabric details (#456). */
export function ProductForm({
  product,
  categories,
  canSuggest,
  templates,
  startWith,
}: ProductFormProps) {
  const t = useTranslations('ProductForm');
  const tStatus = useTranslations('ProductStatus');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(product.version, state, pending);
  const form = useFirstInvalid(state, pending);
  const now = fieldsOf(product);
  const details = useDetailsText(product);
  const values = state.typed ?? now;
  const field = (name: ProductField) => {
    const error = state.errors?.[name];
    return { name, label: t(name), error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  /** A saved value in words. */
  const shown = (name: ProductField): ReactNode => {
    if (name === 'status') return tStatus(product.status);
    if (name === 'categoryId') {
      return categories.find(({ id }) => id === now.categoryId)?.name ?? '—';
    }
    const text = name in details ? details[name as keyof typeof details] : now[name];
    if (text === '') return t('nothing');
    return name.startsWith('description') ? <StaffRichText text={text} heading={3} /> : text;
  };
  return (
    <form ref={form} action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      {/* Saving resets the form when it is done: what was changed meanwhile would be lost. */}
      <fieldset disabled={pending} className="contents">
        <input type="hidden" name="id" value={product.id} />
        <input type="hidden" name="version" value={version} />
        <LanguageTabs values={values} answer={state} list={EXTRA_LIST}>
          <InLanguage language="uk">
            <FormField
              {...field('nameUk')}
              lang="uk"
              defaultValue={values.nameUk}
              maxLength={200}
              autoComplete="off"
              required
            />
            <RichTextField
              {...field('descriptionUk')}
              lang="uk"
              defaultValue={values.descriptionUk}
              disabled={pending}
            />
            {canSuggest && (
              <ProductTextHelper language="uk" product={product} categories={categories} />
            )}
          </InLanguage>
          {TRANSLATIONS.map((language) => (
            <InLanguage key={language} language={language}>
              <FormField
                {...field(fieldIn(language, 'name'))}
                defaultValue={values[fieldIn(language, 'name')]}
                maxLength={200}
                autoComplete="off"
                lang={language}
                hint={t(`translationHint.${language}`)}
              />
              <Original name="name" />
              <RichTextField
                {...field(fieldIn(language, 'description'))}
                defaultValue={values[fieldIn(language, 'description')]}
                disabled={pending}
                lang={language}
              />
              <Original name="description" formatted />
              {canSuggest && (
                <ProductTextHelper language={language} product={product} categories={categories} />
              )}
            </InLanguage>
          ))}
          <SelectField {...field('categoryId')} value={values.categoryId}>
            <CategoryOptions options={categories} />
          </SelectField>
          <SelectField {...field('status')} value={values.status}>
            {PRODUCT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`statuses.${status}`)}
              </option>
            ))}
          </SelectField>
          <SlugField current={product.slug} value={values.slug} error={field('slug').error} />
          <SearchTextsFields
            path={`/product/${product.slug}`}
            saved={now}
            values={values}
            field={field}
          />
          <DetailsFields
            productId={product.id}
            templates={templates}
            startWith={startWith}
            answer={state}
            byLength={product.variants[0]?.measure === 'length'}
            values={values}
            field={field}
          />
        </LanguageTabs>
        {/* By the button: the top of this long form is out of sight. */}
        <FormResult
          state={state}
          problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
        >
          {state.problem === 'stale_version' && (
            <>
              <p>{t('now')}</p>
              <dl className="mt-2 flex flex-col gap-2 text-foreground">
                {PRODUCT_FIELDS.filter((name) => now[name] !== values[name]).map((name) => (
                  <div key={name}>
                    <dt className="font-medium">{t(name)}</dt>
                    <dd className="break-words whitespace-pre-line">{shown(name)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </FormResult>
        <div aria-live="polite" className="empty:hidden">
          {state.missing !== undefined && (
            <div className="flex flex-col gap-2 border-l-2 border-foreground pl-4 text-sm">
              <p className="font-medium">{t('missing.title')}</p>
              <ul className="list-disc pl-5">
                {state.missing.map((what) => (
                  <li key={what}>{t(`missing.${what}`)}</li>
                ))}
              </ul>
              <Button
                type="submit"
                name="confirmed"
                value="yes"
                variant="outline"
                className="h-10 self-start px-4"
              >
                {t('missing.confirm')}
              </Button>
            </div>
          )}
        </div>
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('save')}
        </Button>
      </fieldset>
    </form>
  );
}
