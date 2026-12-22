import { Input, Label } from '@shop/ui';
import type { ComponentProps } from 'react';

import { PasswordInput } from './password-input';

interface AuthFieldProps extends Omit<ComponentProps<typeof Input>, 'id' | 'name'> {
  name: string;
  label: string;
  /** Shown under the field and tied to it for screen readers; `undefined` when it is valid. */
  error?: string;
  /** Always shown under the field, e.g. the password rules. */
  hint?: string;
  /**
   * For a password field: a new value (the form's last attempt) hides the password again after
   * a failed submit (#321, decision 3).
   */
  attempt?: number;
}

/** One labelled input of the sign-in and register forms, with its error and hint. */
export function AuthField({ name, label, error, hint, attempt, type, ...input }: AuthFieldProps) {
  const id = `field-${name}`;
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {type === 'password' ? (
        <PasswordInput
          key={attempt}
          id={id}
          name={name}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={described === '' ? undefined : described}
          {...input}
        />
      ) : (
        <Input
          type={type}
          id={id}
          name={name}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={described === '' ? undefined : described}
          {...input}
        />
      )}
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
