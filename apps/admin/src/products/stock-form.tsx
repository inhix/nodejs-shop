'use client';

import { STOCK_CHANGE_REASONS } from '@shop/contracts';
import type { AdminVariant } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { keepingTyped } from '../staff/lost-answer';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { typedIn } from './form-input';
import { FormResult } from './form-result';
import { useProductWords } from './use-product-words';
import { setStock } from './variant-actions';
import { STOCK_FIELDS } from './variant-input';
import type { StockField, StockFormState } from './variant-input';

const send = keepingTyped<StockFormState>(setStock, (form) => ({
  problem: 'unavailable',
  typed: typedIn(form, STOCK_FIELDS),
}));

/**
 * How much of a variant is free to sell, and why it changed (#465). Staff count without the goods
 * of open orders, packed or not; the API adds those itself (#484 W1).
 */
export function StockForm({ variant }: { variant: AdminVariant }) {
  const t = useTranslations('StockForm');
  const { amount } = useProductWords();
  const [state, run, pending] = useActionState(send, {});
  const { measure, stock } = variant;
  const form = useFirstInvalid(state, pending);
  const expected = useSeen(stock, state, pending);
  const field = (name: StockField) => {
    const error = state.errors?.[name];
    return { name, error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  return (
    <form ref={form} action={run} noValidate>
      <fieldset disabled={pending} className="flex flex-col gap-4">
        <input type="hidden" name="id" value={variant.id} />
        <input type="hidden" name="measure" value={measure} />
        <input type="hidden" name="expectedOnHand" value={expected.onHand} />
        <input type="hidden" name="expectedReserved" value={expected.reserved} />
        <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          {(['onHand', 'reserved', 'available'] as const).map((part) => (
            <div key={part} className="col-span-2 grid grid-cols-subgrid last:font-medium">
              <dt>{t(`now.${part}`)}</dt>
              <dd className="text-right tabular-nums">{amount(measure, stock[part])}</dd>
            </div>
          ))}
        </dl>
        <p>{t(`howTo.${measure}`)}</p>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <FormField
            {...field('available')}
            label={t(`available.${measure}`)}
            hint={t('availableHint')}
            defaultValue={state.typed?.available}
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
