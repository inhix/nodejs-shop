'use client';

import { FIBRES } from '@shop/contracts';
import { Input } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { compositionIn, compositionText } from './product-details-input';

interface CompositionFieldProps {
  /** The composition as the form holds it at first. */
  value: string;
  error: string | undefined;
}

/** A share for each fibre, with their total: a fibre cannot be listed twice this way. */
export function CompositionField({ value, error }: CompositionFieldProps) {
  const t = useTranslations('ProductForm');
  const tFabric = useTranslations('Fabric');
  const [shares, setShares] = useState(() => new Map(compositionIn(value)));
  const total = [...shares.values()].reduce((sum, share) => sum + (Number(share) || 0), 0);
  return (
    <fieldset
      aria-describedby={
        error === undefined ? 'composition-total' : 'composition-total composition-error'
      }
      className="flex flex-col gap-2"
    >
      <legend className="mb-2 text-sm font-medium">{t('composition')}</legend>
      <input type="hidden" name="composition" value={compositionText([...shares])} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 sm:gap-x-6">
        {FIBRES.map((fibre) => (
          <label key={fibre} className="flex items-center justify-between gap-2 text-sm">
            {tFabric(`fibre.${fibre}`)}
            <span className="flex items-center gap-1">
              <Input
                value={shares.get(fibre) ?? ''}
                onChange={(event) => {
                  setShares(new Map(shares).set(fibre, event.target.value));
                }}
                inputMode="numeric"
                maxLength={3}
                autoComplete="off"
                aria-invalid={error === undefined ? undefined : true}
                className="w-14 text-right"
              />
              %
            </span>
          </label>
        ))}
      </div>
      <p id="composition-total" className="text-sm text-muted-foreground">
        {total === 0 ? t('compositionHint') : t('compositionTotal', { total })}
      </p>
      {error !== undefined && (
        <p id="composition-error" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
