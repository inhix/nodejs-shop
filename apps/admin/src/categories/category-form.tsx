'use client';

import type { AdminCategoryListItem } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { InLanguage, LanguageTabs, Original } from '../staff/language-tabs';
import { fieldIn, TRANSLATIONS } from '../staff/languages';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { RichTextField } from '../staff/rich-text/rich-text-field';
import { SearchTextsFields } from '../staff/search-texts-fields';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { saveCategory } from './category-form-actions';
import { categoryOptions } from './category-options';
import { CATEGORY_FIELDS, CATEGORY_TEXT_FIELDS, fieldsOf } from './category-form-state';
import type { CategoryField, CategoryFormState, TypedCategory } from './category-form-state';
import type { CategoryOption } from './category-tree';
import { StaffRichText } from '../staff/rich-text/staff-rich-text';

const send = keepingTyped<CategoryFormState>(saveCategory, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, CATEGORY_FIELDS),
}));

const EMPTY = Object.fromEntries(CATEGORY_FIELDS.map((name) => [name, ''])) as Record<
  CategoryField,
  string
>;

interface CategoryFormProps {
  /** The category to change; a new one without it. */
  category?: AdminCategoryListItem;
  parents: readonly CategoryOption[];
  /** The parent a new category starts with. */
  parentId?: string;
}

/** The names, the parent, the page's address (#443) and, once saved, its texts (#630). */
export function CategoryForm({ category, parents, parentId = '' }: CategoryFormProps) {
  const t = useTranslations('CategoryForm');
  const [state, run, pending] = useActionState(send, {});
  const version = useSeen(category?.version, state, pending);
  const form = useFirstInvalid(state, pending);
  const now = category === undefined ? { ...EMPTY, parentId } : fieldsOf(category);
  const values: TypedCategory = state.typed ?? now;
  const field = (name: CategoryField) => {
    const error = state.errors?.[name];
    return { name, label: t(name), error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  const slug = (
    <FormField
      {...field('slug')}
      defaultValue={values.slug}
      maxLength={100}
      autoComplete="off"
      spellCheck={false}
      hint={category === undefined ? t('slugHint') : undefined}
    />
  );
  return (
    <form ref={form} action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {state.saved === true && (
          <Alert role="note">
            <AlertDescription>{t('saved')}</AlertDescription>
          </Alert>
        )}
        {(state.errors !== undefined || state.problem !== undefined) && (
          <Alert role="note" variant="destructive">
            <AlertDescription>
              {state.problem === undefined ? t('invalid') : t(`problems.${state.problem}`)}
              {state.problem === 'stale_version' && category !== undefined && (
                <p>
                  {t('now', {
                    name: category.name.uk,
                    english: category.name.en ?? t('noName'),
                    russian: category.name.ru ?? t('noName'),
                    parent:
                      parents.find((parent) => parent.id === category.parentId)?.name ?? t('top'),
                    slug: category.slug,
                  })}
                </p>
              )}
              {state.problem === 'stale_version' && (
                <dl className="flex flex-col gap-2 text-foreground empty:hidden">
                  {CATEGORY_TEXT_FIELDS.filter((name) => now[name] !== values[name]).map((name) => (
                    <div key={name}>
                      <dt className="font-medium">{t(name)}</dt>
                      <dd className="break-words whitespace-pre-line">
                        {now[name] === '' ? (
                          t('nothing')
                        ) : name.startsWith('description') ? (
                          <StaffRichText text={now[name]} heading={3} />
                        ) : (
                          now[name]
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
      {category !== undefined && (
        <>
          <input type="hidden" name="id" value={category.id} />
          <input type="hidden" name="version" value={version} />
        </>
      )}
      <LanguageTabs values={values} answer={state}>
        <InLanguage language="uk">
          <FormField
            {...field('nameUk')}
            lang="uk"
            defaultValue={values.nameUk}
            maxLength={200}
            autoComplete="off"
            required
          />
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
          </InLanguage>
        ))}
        <SelectField
          {...field('parentId')}
          value={values.parentId}
          options={[{ value: '', label: t('top') }, ...categoryOptions(parents)]}
        />
        {category === undefined ? (
          slug
        ) : (
          <details open={values.slug !== category.slug || state.errors?.slug !== undefined}>
            <summary className="cursor-pointer py-1 text-sm underline underline-offset-4">
              {t('slugChange')}
            </summary>
            <div className="mt-2 flex flex-col gap-3 border-l-2 border-foreground pl-4">
              <p className="text-sm">
                {t('slugNow', { slug: category.slug })}
                <br />
                {t('slugWarning')}
              </p>
              {slug}
            </div>
          </details>
        )}
        {category !== undefined && (
          <>
            <InLanguage language="uk">
              <RichTextField
                {...field('descriptionUk')}
                lang="uk"
                defaultValue={values.descriptionUk}
                disabled={pending}
                hint={t('descriptionHint')}
              />
            </InLanguage>
            {TRANSLATIONS.map((language) => (
              <InLanguage key={language} language={language}>
                <RichTextField
                  {...field(fieldIn(language, 'description'))}
                  defaultValue={values[fieldIn(language, 'description')]}
                  disabled={pending}
                  lang={language}
                />
                <Original name="description" formatted />
              </InLanguage>
            ))}
            <SearchTextsFields
              path={`/catalog/${category.slug}`}
              saved={now}
              values={values}
              field={field}
            />
          </>
        )}
      </LanguageTabs>
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('working') : category === undefined ? t('create') : t('save')}
      </Button>
    </form>
  );
}
