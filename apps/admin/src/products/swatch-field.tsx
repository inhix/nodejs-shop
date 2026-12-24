'use client';

import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

interface SwatchFieldProps {
  value: string;
  error: string | undefined;
}

/** The shade of the variant's colour square: typed, or picked from the browser's palette. */
export function SwatchField({ value, error }: SwatchFieldProps) {
  const t = useTranslations('VariantForm');
  const [shade, setShade] = useState(value);
  return (
    <div className="flex items-start gap-2">
      <div className="flex-1">
        <FormField
          name="swatchHex"
          label={t('swatchHex')}
          hint={t('swatchHint')}
          error={error}
          value={shade}
          onChange={(event) => {
            setShade(event.target.value);
          }}
          maxLength={7}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <input
        type="color"
        aria-label={t('swatchPick')}
        // The palette always has a colour; the field beside it says whether one is set.
        value={/^#[0-9a-f]{6}$/i.test(shade) ? shade : '#ffffff'}
        onChange={(event) => {
          setShade(event.target.value);
        }}
        className="mt-5 h-8 w-12 cursor-pointer border border-input bg-background p-0.5"
      />
    </div>
  );
}
