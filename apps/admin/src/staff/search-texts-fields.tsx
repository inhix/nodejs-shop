import { SEARCH_DESCRIPTION_LENGTH, SEARCH_TITLE_LENGTH } from '@shop/contracts';
import { FormField } from '@shop/ui';
import { plainRichText } from '@shop/ui/rich-text';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

import { InLanguage, Original } from './language-tabs';
import { fieldIn, inEvery, TRANSLATIONS } from './languages';
import { SEARCH_FIELDS } from './search-texts';
import type { SearchField } from './search-texts';
import { TextAreaField } from './text-area-field';

/** What the page shows, which search engines get while the fields are empty. */
const PAGE_FIELDS = inEvery('name', 'description');
type Texts = Readonly<Record<SearchField | (typeof PAGE_FIELDS)[number], string>>;

/** What a search engine gets of a field: a description without its formatting (#636). */
function shownText(name: keyof Texts, value: string): string {
  return (name.startsWith('description') ? plainRichText(value) : value).trim();
}

interface SearchTextsFieldsProps {
  /** The page's address without the language, e.g. `/product/lon`. */
  path: string;
  /** What is saved now, and what the form's fields start with. */
  saved: Texts;
  values: Texts;
  field: (name: SearchField) => { name: string; label: string; error: string | undefined };
}

/**
 * How a page looks in Google (#630), folded away: without it the shop uses the name and the
 * description, so the preview follows those fields of the form too. Longer texts than Google
 * shows are saved all the same (decision 2).
 */
export function SearchTextsFields({ path, saved, values, field }: SearchTextsFieldsProps) {
  const t = useTranslations('SearchTexts');
  const box = useRef<HTMLDetailsElement>(null);
  const [texts, setTexts] = useState<Texts>(
    () =>
      Object.fromEntries(
        [...PAGE_FIELDS, ...SEARCH_FIELDS].map((name) => [name, shownText(name, values[name])]),
      ) as Texts,
  );
  const read = useCallback(() => {
    const form = box.current?.closest('form');
    if (form == null) return;
    const data = new FormData(form);
    setTexts((before) => {
      const now = { ...before };
      for (const name of [...PAGE_FIELDS, ...SEARCH_FIELDS]) {
        const value = data.get(name);
        if (typeof value === 'string') now[name] = shownText(name, value);
      }
      return now;
    });
  }, []);
  useEffect(() => {
    const form = box.current?.closest('form');
    form?.addEventListener('input', read);
    return () => form?.removeEventListener('input', read);
  }, [read]);
  const props = (key: SearchField, recommended: number, maxLength: number) => {
    const count = Array.from(texts[key]).length;
    return {
      ...field(key),
      defaultValue: values[key],
      maxLength,
      autoComplete: 'off',
      hint: t(count > recommended ? 'tooLong' : 'length', { count, recommended }),
    };
  };
  return (
    <details
      ref={box}
      // The helper fills in texts without typing (#563).
      onToggle={read}
      open={SEARCH_FIELDS.some(
        (key) => values[key] !== saved[key] || field(key).error !== undefined,
      )}
    >
      <summary className="cursor-pointer py-1 text-sm underline underline-offset-4">
        {t('title')}
      </summary>
      <div className="mt-2 flex flex-col gap-4 border-l-2 border-foreground pl-4">
        <p className="text-sm">{t('about')}</p>
        <InLanguage language="uk">
          <FormField {...props('seoTitleUk', SEARCH_TITLE_LENGTH, 200)} lang="uk" />
          <TextAreaField
            {...props('seoDescriptionUk', SEARCH_DESCRIPTION_LENGTH, 500)}
            lang="uk"
            className="min-h-16"
          />
          <Preview
            label={t('preview.uk')}
            path={path}
            title={texts.seoTitleUk || texts.nameUk}
            description={texts.seoDescriptionUk || texts.descriptionUk}
          />
        </InLanguage>
        {TRANSLATIONS.map((language) => (
          <InLanguage key={language} language={language}>
            <FormField
              {...props(fieldIn(language, 'seoTitle'), SEARCH_TITLE_LENGTH, 200)}
              lang={language}
            />
            <Original name="seoTitle" />
            <TextAreaField
              {...props(fieldIn(language, 'seoDescription'), SEARCH_DESCRIPTION_LENGTH, 500)}
              className="min-h-16"
              lang={language}
            />
            <Original name="seoDescription" />
            <Preview
              label={t(`preview.${language}`)}
              path={`/${language}${path}`}
              title={
                texts[fieldIn(language, 'seoTitle')] ||
                texts[fieldIn(language, 'name')] ||
                texts.nameUk
              }
              description={
                texts[fieldIn(language, 'seoDescription')] ||
                texts[fieldIn(language, 'description')] ||
                texts.descriptionUk
              }
            />
          </InLanguage>
        ))}
      </div>
    </details>
  );
}

interface PreviewProps {
  label: string;
  path: string;
  title: string;
  description: string;
}

/** About what a search result shows: both texts cut where Google cuts them. */
function Preview({ label, path, title, description }: PreviewProps) {
  const t = useTranslations('SearchTexts');
  return (
    <figure className="flex flex-col gap-1 border p-3 text-sm">
      <figcaption className="text-muted-foreground">{label}</figcaption>
      <p className="break-all text-muted-foreground">{path}</p>
      <p className="text-base font-medium break-words">{cut(title, SEARCH_TITLE_LENGTH)}</p>
      <p className="break-words">
        {description === ''
          ? t('preview.noDescription')
          : cut(description, SEARCH_DESCRIPTION_LENGTH)}
      </p>
    </figure>
  );
}

function cut(text: string, length: number): string {
  const characters = Array.from(text.replace(/\s+/gu, ' '));
  return characters.length <= length
    ? characters.join('')
    : `${characters.slice(0, length).join('').trimEnd()}…`;
}
