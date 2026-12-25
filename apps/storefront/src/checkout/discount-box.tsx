'use client';

import { Button, Input, Label } from '@shop/ui';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';

interface DiscountBoxProps {
  /** The code on the order, or `null`. */
  appliedCode: string | null;
  /** The code just refused: it stays in the field, so a typo can be corrected (#430 P11). */
  refusedCode?: string;
  /** Why the code last tried does not apply, translated; `undefined` for none. */
  error?: string;
  pending: boolean;
  /** Checks a code: the form's data, with the checkout's contacts added by the caller. */
  onCheck: (form: FormData) => void;
  onRemove: () => void;
}

/**
 * "Маєте промокод?" in the checkout's summary (#330, decisions 1–3): a code checked on
 * "Застосувати", or the applied code with a remove button. Its own form, outside the
 * checkout's: forms cannot be nested. The page has two, one of them hidden: above the button on
 * a phone, in the summary on a wide screen (#430 P17).
 */
export function DiscountBox({
  appliedCode,
  refusedCode = '',
  error,
  pending,
  onCheck,
  onRemove,
}: DiscountBoxProps) {
  const t = useTranslations('Checkout');
  const id = useId();
  if (appliedCode !== null) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-sm">
        <span>{t('discount.applied', { code: appliedCode })}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('discount.remove', { code: appliedCode })}
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    );
  }
  return (
    <form action={onCheck} className="flex flex-col gap-1.5">
      <Label htmlFor={`${id}-code`}>{t('discount.label')}</Label>
      <div className="flex gap-2">
        <Input
          id={`${id}-code`}
          name="code"
          defaultValue={refusedCode}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={32}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
        />
        <Button type="submit" variant="outline" disabled={pending} className="h-11">
          {pending ? t('discount.applying') : t('discount.apply')}
        </Button>
      </div>
      {error !== undefined && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
