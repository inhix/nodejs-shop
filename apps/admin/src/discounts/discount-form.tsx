'use client';

import type { AdminDiscountCode } from '@shop/contracts';
import { DISCOUNT_KINDS } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { FormResult } from '../products/form-result';
import { keepingTyped } from '../staff/lost-answer';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { createDiscount, saveDiscount } from './discount-actions';
import { DISCOUNT_FIELDS, discountFieldsOf } from './discount-input';
import type { DiscountField, DiscountFormState } from './discount-input';
import { SWITCHES } from './list-query';

const lost = (form: FormData): DiscountFormState => ({
  problem: 'unavailable',
  typed: typedIn(form, DISCOUNT_FIELDS),
});
const create = keepingTyped(createDiscount, lost);
const save = keepingTyped(saveDiscount, lost);

/** A code's rules; a new code without one. A used code keeps what it takes off (#487). */
export function DiscountForm({ code }: { code?: AdminDiscountCode }) {
  const t = useTranslations('DiscountForm');
  const tList = useTranslations('Discounts');
  const [state, run, pending] = useActionState(code === undefined ? create : save, {});
  const form = useFirstInvalid(state, pending);
  const seen = useSeen(code, state, pending);
  const now = discountFieldsOf(code);
  const values = state.typed ?? now;
  const used = code !== undefined && code.redemptionCount > 0;
  const field = (name: DiscountField) => {
    const error = state.errors?.[name];
    return { name, label: t(name), error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  const number = { inputMode: 'decimal', maxLength: 20, autoComplete: 'off' } as const;
  const shown = (name: DiscountField): string => {
    if (now[name] === '') return t('nothing');
    if (name === 'kind') return t(`kinds.${now.kind === 'percent' ? 'percent' : 'fixed'}`);
    if (name === 'active') return tList(`switches.${now.active === 'on' ? 'on' : 'off'}`);
    return now[name];
  };
  /** What a colleague saved meanwhile, where it is not what this form would save. */
  const changed = DISCOUNT_FIELDS.filter(
    (name) =>
      name !== 'code' && !(used && ['kind', 'value'].includes(name)) && now[name] !== values[name],
  );
  return (
    <form ref={form} action={run} className="flex max-w-xl flex-col gap-4" noValidate>
      <FormResult
        state={state}
        problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
      >
        {state.problem === 'stale_version' && changed.length > 0 && (
          <>
            <p>{t('now')}</p>
            <dl className="mt-2 flex flex-col gap-1 text-foreground">
              {changed.map((name) => (
                <div key={name} className="flex gap-2">
                  <dt className="font-medium">{t(name)}:</dt>
                  <dd className="break-words">{shown(name)}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </FormResult>
      {/* Saving resets the form when it is done: what was changed meanwhile would be lost. */}
      <fieldset disabled={pending} className="contents">
        {seen === undefined ? (
          <FormField
            {...field('code')}
            hint={t('codeHint')}
            defaultValue={values.code}
            maxLength={32}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
          />
        ) : (
          <>
            <input type="hidden" name="id" value={seen.id} />
            <input type="hidden" name="version" value={seen.version} />
            <input type="hidden" name="startsAt" value={seen.startsAt ?? ''} />
            <input type="hidden" name="endsAt" value={seen.endsAt ?? ''} />
          </>
        )}
        {used ? (
          <p className="border-l-2 border-foreground pl-4 text-sm">{t('usedNote')}</p>
        ) : (
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <SelectField {...field('kind')} value={values.kind}>
              {DISCOUNT_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`kinds.${kind}`)}
                </option>
              ))}
            </SelectField>
            <FormField
              {...field('value')}
              {...number}
              hint={t('valueHint')}
              defaultValue={values.value}
              required
            />
          </div>
        )}
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <FormField
            {...field('minOrder')}
            {...number}
            hint={t('minOrderHint')}
            defaultValue={values.minOrder}
          />
          <FormField
            {...field('maxRedemptions')}
            {...number}
            hint={t('maxRedemptionsHint')}
            defaultValue={values.maxRedemptions}
          />
          <FormField
            {...field('startsOn')}
            type="date"
            hint={t('startsOnHint')}
            defaultValue={values.startsOn}
          />
          <FormField
            {...field('endsOn')}
            type="date"
            hint={t('endsOnHint')}
            defaultValue={values.endsOn}
          />
        </div>
        <SelectField {...field('active')} value={values.active} hint={t('activeHint')}>
          {SWITCHES.map((option) => (
            <option key={option} value={option}>
              {tList(`switches.${option}`)}
            </option>
          ))}
        </SelectField>
        <FormField
          {...field('note')}
          hint={t('noteHint')}
          defaultValue={values.note}
          maxLength={200}
          autoComplete="off"
        />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t(code === undefined ? 'create' : 'save')}
        </Button>
      </fieldset>
    </form>
  );
}
