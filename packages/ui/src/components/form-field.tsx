import type { ComponentProps } from 'react';

import { Input } from './input.js';
import { Label } from './label.js';

interface FormFieldProps extends Omit<ComponentProps<typeof Input>, 'name'> {
  name: string;
  /** Only when a page has two fields of this name; `field-{name}` otherwise. */
  id?: string;
  label: string;
  /** Shown under the field and tied to it for screen readers; `undefined` when it is valid. */
  error?: string;
  /** Always shown under the field, e.g. the password rules. */
  hint?: string;
}

/** One labelled input with its error and hint, both tied to it for screen readers. */
export function FormField({
  name,
  label,
  error,
  hint,
  id = `field-${name}`,
  ...input
}: FormFieldProps) {
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described === '' ? undefined : described}
        {...input}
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
