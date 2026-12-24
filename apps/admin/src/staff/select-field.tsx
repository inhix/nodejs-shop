import { Label } from '@shop/ui';
import type { ReactNode } from 'react';

interface SelectFieldProps {
  name: string;
  label: string;
  value: string | undefined;
  /** Shown under the field and tied to it for screen readers; `undefined` when it is valid. */
  error?: string;
  children: ReactNode;
}

/** One labelled choice from a list, as `FormField` is for text. */
export function SelectField({ name, label, value = '', error, children }: SelectFieldProps) {
  const id = `field-${name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        // React resets a form after its action to the choice the select was first drawn with; a
        // new value needs a new select.
        key={value}
        id={id}
        name={name}
        defaultValue={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        className="h-8 w-full min-w-0 border border-input bg-background px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm"
      >
        {children}
      </select>
      {error !== undefined && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
