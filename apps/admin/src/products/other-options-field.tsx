'use client';

import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { otherOptionsIn } from './variant-input';

const NAMED = ['waist', 'length', 'height'] as const;

interface OtherOptionsFieldProps {
  value: string;
  error: string | undefined;
}

/** The options an older variant has besides colour and size; none can be added (#465). */
export function OtherOptionsField({ value, error }: OtherOptionsFieldProps) {
  const t = useTranslations('VariantForm');
  const [options, setOptions] = useState(() => otherOptionsIn(value));
  const label = (key: string) => {
    const named = NAMED.find((known) => known === key);
    return named === undefined ? key : t(`options.${named}`);
  };
  return (
    <>
      <input type="hidden" name="other" value={JSON.stringify(options)} />
      {options.map(([key, text]) => (
        <FormField
          key={key}
          name={`option-${key}`}
          label={label(key)}
          error={error}
          value={text}
          onChange={(event) => {
            const typed = event.target.value;
            setOptions(options.map((option) => (option[0] === key ? [key, typed] : option)));
          }}
          maxLength={100}
          autoComplete="off"
        />
      ))}
    </>
  );
}
