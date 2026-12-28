'use client';

import { maxLineQuantity, quantityFits } from '@shop/contracts';
import type { ShopLocale as Locale, Money, QuantityRule } from '@shop/contracts';
import { Button, cn, formatLength, Input } from '@shop/ui';
import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { lengthText, nearestFittingLength, parseLength, quickLengths } from './length';

export interface FabricLength {
  readonly rule: QuantityRule;
  /** The API's price for 10 cm: the preview multiplies it as the cart does. */
  readonly unitPrice: Money;
  readonly pricePerMetre: Money;
}

interface LengthPickerProps {
  rule: FabricLength['rule'];
  locale: Locale;
  /** The chosen length in 10 cm steps, or `null` while what is typed does not fit. */
  onLengthChange: (steps: number | null) => void;
}

/**
 * The length of fabric to add (#374): a field in metres ("1,3"), − / + by the fabric's step, quick
 * lengths of 1, 2 and 5 m where the fabric is cut to them. The form shows the line's total. The field is named
 * `length`, so the form posts it without scripts too; a length that does not fit is never rounded,
 * the rule under the field says what does (decision 1).
 */
export function LengthPicker({ rule, locale, onLengthChange }: LengthPickerProps) {
  const t = useTranslations('Product.length');
  const id = useId();
  const [text, setText] = useState(() => lengthText(rule.minQuantity, locale));
  const steps = parseLength(text);
  const fits = steps !== null && quantityFits(rule, steps);
  const max = maxLineQuantity(rule.measure);

  const show = (next: string) => {
    setText(next);
    const parsed = parseLength(next);
    onLengthChange(parsed !== null && quantityFits(rule, parsed) ? parsed : null);
  };
  const setSteps = (next: number) => {
    show(lengthText(next, locale));
  };
  const decrease = () => {
    if (fits) setSteps(Math.max(rule.minQuantity, steps - rule.quantityStep));
    else setSteps(rule.minQuantity);
  };
  const increase = () => {
    const next = fits ? steps + rule.quantityStep : nearestFittingLength(rule, steps ?? 0);
    if (next !== null && next <= max) setSteps(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="text-sm font-semibold">
          {t('label')}
        </label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-11"
            onClick={decrease}
            disabled={fits && steps <= rule.minQuantity}
            aria-label={t('decrease')}
            aria-controls={id}
          >
            <Minus aria-hidden="true" />
          </Button>
          <div className="relative">
            <Input
              id={id}
              name="length"
              inputMode="decimal"
              autoComplete="off"
              value={text}
              onChange={(event) => {
                show(event.target.value);
              }}
              aria-invalid={!fits}
              aria-describedby={`${id}-rule`}
              className="h-11 w-24 pr-8 text-center text-base tabular-nums"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground"
            >
              {t('unit')}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-11"
            onClick={increase}
            disabled={fits && steps + rule.quantityStep > max}
            aria-label={t('increase')}
            aria-controls={id}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
        <p
          id={`${id}-rule`}
          className={cn('text-sm', fits ? 'text-muted-foreground' : 'text-destructive')}
        >
          {t('rule', {
            min: formatLength(rule.minQuantity, locale),
            step: String(rule.quantityStep * 10),
          })}
        </p>
      </div>
      {quickLengths(rule).length > 0 && (
        <div role="group" aria-label={t('quick')} className="flex flex-wrap gap-2">
          {quickLengths(rule).map((quick) => (
            <button
              key={quick}
              type="button"
              onClick={() => {
                setSteps(quick);
              }}
              aria-pressed={steps === quick}
              className={cn(
                'inline-flex h-10 items-center border px-4 text-sm tabular-nums',
                steps === quick
                  ? 'border-2 border-foreground font-semibold'
                  : 'border-border hover:border-foreground',
              )}
            >
              {formatLength(quick, locale)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
