'use client';

import { LOCALES, MAX_EXTRA_SPECS } from '@shop/contracts';
import { Button, Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { InLanguage, OriginalText } from '../staff/language-tabs';
import { TRANSLATIONS } from '../staff/languages';
import type { ListField } from '../staff/languages';
import { EMPTY_ROW, extraRowsIn, extraText } from './product-details-input';
import type { TypedExtraRow } from './product-details-input';

interface ExtraRowsFieldProps {
  /** The rows as the form holds them at first. */
  value: string;
  error: string | undefined;
}

/** Each language's columns of a row, with the Ukrainian ones they translate. */
const COLUMNS = {
  uk: [
    ['labelUk', 'labelUk'],
    ['valueUk', 'valueUk'],
  ],
  en: [
    ['labelEn', 'labelUk'],
    ['valueEn', 'valueUk'],
  ],
  ru: [
    ['labelRu', 'labelUk'],
    ['valueRu', 'valueUk'],
  ],
} as const;

/** The rows for the languages' tabs: a name and a value are translated apart. */
export const EXTRA_LIST: ListField = {
  name: 'extra',
  untranslated: (value, language) =>
    extraRowsIn(value)
      .flatMap((row) => COLUMNS[language].map(([own, original]) => [row[own], row[original]]))
      .filter(([own = '', original = '']) => original.trim() !== '' && own.trim() === '').length,
};

/** Facts without a field of their own ("Плетіння: полотняне"), in the order customers see them. */
export function ExtraRowsField({ value, error }: ExtraRowsFieldProps) {
  const t = useTranslations('ProductForm');
  // The key keeps each row's inputs its own when one above it is removed.
  const [rows, setRows] = useState(() => extraRowsIn(value).map((row, key) => ({ key, row })));
  const change = (key: number, column: keyof TypedExtraRow, text: string) => {
    setRows(
      rows.map((item) => (item.key === key ? { key, row: { ...item.row, [column]: text } } : item)),
    );
  };
  return (
    <fieldset
      aria-describedby={error === undefined ? undefined : 'extra-error'}
      className="flex flex-col gap-3"
    >
      <legend className="mb-1 text-sm font-medium">{t('extra')}</legend>
      <InLanguage language="uk">
        <p className="text-sm text-muted-foreground">{t('extraHint')}</p>
      </InLanguage>
      {rows.length === 0 &&
        TRANSLATIONS.map((language) => (
          <InLanguage key={language} language={language}>
            <p className="text-sm text-muted-foreground">{t('extraNone')}</p>
          </InLanguage>
        ))}
      <input type="hidden" name="extra" value={extraText(rows.map(({ row }) => row))} />
      {rows.map(({ key, row }, index) => (
        <div
          key={key}
          role="group"
          aria-label={t('extraRow', { number: index + 1 })}
          className="flex flex-col gap-2 border-l-2 pl-4"
        >
          {LOCALES.map((language) => (
            <InLanguage key={language} language={language} className="grid grid-cols-2 gap-2">
              {COLUMNS[language].map(([column, original]) => (
                <div key={column} className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    {t(`extraColumns.${column}`)}
                    <Input
                      value={row[column]}
                      onChange={(event) => {
                        change(key, column, event.target.value);
                      }}
                      maxLength={200}
                      autoComplete="off"
                      lang={language}
                    />
                  </label>
                  {column !== original && <OriginalText text={row[original]} />}
                </div>
              ))}
            </InLanguage>
          ))}
          <InLanguage language="uk" className="flex">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRows(rows.filter((item) => item.key !== key));
              }}
            >
              {t('extraRemove')}
            </Button>
          </InLanguage>
        </div>
      ))}
      {error !== undefined && (
        <p id="extra-error" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {rows.length < MAX_EXTRA_SPECS && (
        <InLanguage language="uk" className="flex">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              const key = Math.max(-1, ...rows.map((item) => item.key)) + 1;
              setRows([...rows, { key, row: EMPTY_ROW }]);
            }}
          >
            {t('extraAdd')}
          </Button>
        </InLanguage>
      )}
    </fieldset>
  );
}
