'use client';

import type { LineKind } from '@shop/contracts';
import { Button } from '@shop/ui';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState, useEffect } from 'react';

import { changeQuantity, removeFromCart } from './cart-actions';
import type { CartActionState } from './cart-actions';
import { announceCartChange } from '../site/cookie-hints';
import { cartErrorKey } from './cart-error';
import type { LineRules } from './cart-line-rules';

interface CartLineControlsProps {
  kind: LineKind;
  variantId: string;
  name: string;
  /** The line's quantity as people read it: "2", or "1,3 м" for fabric (ADR 0032). */
  quantityText: string;
  rules: LineRules;
  /** The label of the button that sets `rules.fixTo`, e.g. "Змінити на 1 м". */
  fixLabel: string | null;
}

const IDLE: CartActionState = { result: 'idle' };

/** The newer of two results, so the line shows what happened last. */
function latest(a: CartActionState, b: CartActionState): CartActionState {
  if (a.result === 'idle') return b;
  if (b.result === 'idle') return a;
  return a.at >= b.at ? a : b;
}

/**
 * A line's quantity buttons and its remove button (#312, decision 5). Two plain forms posting to
 * server actions, so they work before the page's scripts load: − and + are submit buttons of
 * one form, each sending the new quantity as its value. The page renders again with the API's
 * cart after each change.
 */
export function CartLineControls({
  kind,
  variantId,
  name,
  quantityText,
  rules,
  fixLabel,
}: CartLineControlsProps) {
  const t = useTranslations('Cart');
  const [changed, change, changing] = useActionState(changeQuantity, IDLE);
  const [removed, remove, removing] = useActionState(removeFromCart, IDLE);
  const last = latest(changed, removed);
  const doneAt = last.result === 'done' ? last.at : null;
  useEffect(() => {
    if (doneAt !== null) announceCartChange();
  }, [doneAt]);
  const busy = changing || removing;
  const statusId = `line-status-${kind}-${variantId}`;

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex items-center gap-2">
        {!rules.removeOnly && (
          <form action={change} className="flex items-center gap-1">
            <input type="hidden" name="variantId" value={variantId} />
            <Button
              type="submit"
              name="quantity"
              value={rules.decreaseTo}
              variant="outline"
              size="icon"
              className="size-10"
              disabled={!rules.canDecrease || busy}
              aria-label={t('decrease', { name })}
              aria-describedby={statusId}
            >
              <Minus aria-hidden="true" />
            </Button>
            <output
              className="min-w-10 text-center font-semibold whitespace-nowrap tabular-nums"
              aria-label={t('quantity')}
            >
              {quantityText}
            </output>
            <Button
              type="submit"
              name="quantity"
              value={rules.increaseTo}
              variant="outline"
              size="icon"
              className="size-10"
              disabled={!rules.canIncrease || busy}
              aria-label={t('increase', { name })}
              aria-describedby={statusId}
            >
              <Plus aria-hidden="true" />
            </Button>
            {rules.fixTo !== null && fixLabel !== null && (
              <Button
                type="submit"
                name="quantity"
                value={rules.fixTo}
                variant="outline"
                className="ml-2 h-10"
                disabled={busy}
                aria-describedby={statusId}
              >
                {fixLabel}
              </Button>
            )}
          </form>
        )}
        <form action={remove}>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="variantId" value={variantId} />
          <Button
            type="submit"
            variant="ghost"
            disabled={busy}
            aria-label={t('removeLine', { name })}
            className="h-10 text-muted-foreground hover:text-foreground"
          >
            <Trash2 aria-hidden="true" />
            {t('remove')}
          </Button>
        </form>
      </div>
      <p id={statusId} role="status" className="text-sm text-destructive">
        {last.result === 'error' ? t(`errors.${cartErrorKey(last)}`) : null}
      </p>
    </div>
  );
}
