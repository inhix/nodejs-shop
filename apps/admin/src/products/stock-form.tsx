'use client';

import { STOCK_CHANGE_REASONS } from '@shop/contracts';
import type { AdminVariant } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { FormResult } from './form-result';
import { useProductWords } from './use-product-words';
import { setStock } from './variant-actions';
import type { StockField } from './variant-input';

/** The new total of a variant, and why it changed (#465). */
export function StockForm({ variant }: { variant: AdminVariant }) {
  const t = useTranslations('StockForm');
  const { amount } = useProductWords();
  const [state, run, pending] = useActionState(setStock, {});
  const { measure, stock } = variant;
  const form = useFirstInvalid(state, pending);
  const expected = useSeen(stock.onHand, state, pending);
  const field = (name: StockField) => {
    const error = state.errors?.[name];
    const reserved = amount(measure, stock.reserved);
    return { name, error: error === undefined ? undefined : t(`errors.${error}`, { reserved }) };
  };
  return (
    <form ref={form} action={run} noValidate>
      <fieldset disabled={pending} className="flex flex-col gap-4">
        <input type="hidden" name="id" value={variant.id} />
        <input type="hidden" name="measure" value={measure} />
        <input type="hidden" name="expectedOnHand" value={expected} />
        <p>
          {t('now', {
            onHand: amount(measure, stock.onHand),
            reserved: amount(measure, stock.reserved),
          })}
        </p>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <FormField
            {...field('onHand')}
            label={t(`onHand.${measure}`)}
            hint={t('onHandHint')}
            defaultValue={state.typed?.onHand}
            inputMode="decimal"
            maxLength={12}
            autoComplete="off"
          />
          <SelectField {...field('reason')} label={t('reason')} value={state.typed?.reason}>
            <option value="">{t('choose')}</option>
            {STOCK_CHANGE_REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {t(`reasons.${reason}`)}
              </option>
            ))}
          </SelectField>
        </div>
        <FormResult
          state={state}
          problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
        />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('save')}
        </Button>
      </fieldset>
    </form>
  );
}
