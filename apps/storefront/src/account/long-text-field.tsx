import { Label } from '@shop/ui';
import type { ComponentProps } from 'react';

interface LongTextFieldProps extends Omit<ComponentProps<'textarea'>, 'id' | 'name' | 'className'> {
  name: string;
  label: string;
  /** Shown under the field and tied to it for screen readers; `undefined` when it is valid. */
  error?: string;
  /** Always shown under the field. */
  hint?: string;
}

/** `AuthField` for text over several lines. */
export function LongTextField({ name, label, error, hint, ...textarea }: LongTextFieldProps) {
  const id = `field-${name}`;
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        name={name}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described === '' ? undefined : described}
        className="w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm"
        {...textarea}
      />
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
