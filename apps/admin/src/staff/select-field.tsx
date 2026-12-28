'use client';

import { cn, Label, Select } from '@shop/ui';
import type { SelectOption } from '@shop/ui';
import { useEffect, useRef, useState } from 'react';

interface SelectFieldProps {
  name: string;
  label: string;
  value: string | undefined;
  options: readonly SelectOption[];
  hint?: string;
  /** Shown under the field and tied to it for screen readers; `undefined` when it is valid. */
  error?: string;
}

/** One labelled choice from a list, as `FormField` is for text. */
export function SelectField({ name, label, value = '', options, hint, error }: SelectFieldProps) {
  const id = `field-${name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {/* The key: a new value from the server replaces what was chosen here. */}
      <Choice
        key={value}
        id={id}
        name={name}
        initial={value}
        options={options}
        invalid={error !== undefined}
        describedBy={
          cn(hint !== undefined && `${id}-hint`, error !== undefined && `${id}-error`) || undefined
        }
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

interface ChoiceProps {
  id: string;
  name: string;
  initial: string;
  options: readonly SelectOption[];
  invalid: boolean;
  describedBy: string | undefined;
}

function Choice({ id, name, initial, options, invalid, describedBy }: ChoiceProps) {
  // As a native list does: with nothing given that it has, the first one counts.
  const start = options.some(({ value }) => value === initial)
    ? initial
    : (options[0]?.value ?? '');
  const [chosen, setChosen] = useState(start);
  const sent = useRef<HTMLInputElement>(null);
  // React resets a form after its action. That empties real fields only, so this one listens.
  useEffect(() => {
    const form = sent.current?.form;
    const reset = () => {
      setChosen(start);
    };
    form?.addEventListener('reset', reset);
    return () => form?.removeEventListener('reset', reset);
  }, [start]);
  return (
    <>
      <input ref={sent} type="hidden" name={name} value={chosen} />
      <Select
        id={id}
        value={chosen}
        options={options}
        onValueChange={setChosen}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
      />
    </>
  );
}
