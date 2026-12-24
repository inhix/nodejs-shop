'use client';

import { MAX_EXTRA_SPECS } from '@shop/contracts';
import { Button, Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { EMPTY_ROW, extraRowsIn, extraText } from './product-details-input';
import type { TypedExtraRow } from './product-details-input';

interface ExtraRowsFieldProps {
  /** The rows as the form holds them at first. */
  value: string;
  error: string | undefined;
}

const COLUMNS = ['labelUk', 'valueUk', 'labelEn', 'valueEn'] as const;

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
      <p className="text-sm text-muted-foreground">{t('extraHint')}</p>
      <input type="hidden" name="extra" value={extraText(rows.map(({ row }) => row))} />
      {rows.map(({ key, row }, index) => (
        <div
          key={key}
          role="group"
          aria-label={t('extraRow', { number: index + 1 })}
          className="grid grid-cols-2 gap-2 border-l-2 pl-4"
        >
          {COLUMNS.map((column) => (
            <label key={column} className="flex flex-col gap-1 text-sm">
              {t(`extraColumns.${column}`)}
              <Input
                value={row[column]}
                onChange={(event) => {
                  change(key, column, event.target.value);
                }}
                maxLength={200}
                autoComplete="off"
                lang={column.endsWith('En') ? 'en' : undefined}
              />
            </label>
          ))}
          <Button
            type="button"
            variant="outline"
            className="justify-self-start"
            onClick={() => {
              setRows(rows.filter((item) => item.key !== key));
            }}
          >
            {t('extraRemove')}
          </Button>
        </div>
      ))}
      {error !== undefined && (
        <p id="extra-error" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {rows.length < MAX_EXTRA_SPECS && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => {
            const key = Math.max(-1, ...rows.map((item) => item.key)) + 1;
            setRows([...rows, { key, row: EMPTY_ROW }]);
          }}
        >
          {t('extraAdd')}
        </Button>
      )}
    </fieldset>
  );
}
