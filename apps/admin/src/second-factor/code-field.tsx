'use client';

import { FormField } from '@shop/ui';

import { useProblemMessage } from './problem-alert';
import type { Refused } from './problem';

interface CodeFieldProps {
  label: string;
  hint?: string;
  refused: Refused | null;
  /** A recovery code has letters; an app code gets the number keyboard and phone suggestions. */
  kind: 'app' | 'recovery';
}

export function CodeField({ kind, refused, ...field }: CodeFieldProps) {
  const error = useProblemMessage(refused, 'field');
  return (
    <FormField
      name="code"
      type="text"
      inputMode={kind === 'app' ? 'numeric' : 'text'}
      autoComplete={kind === 'app' ? 'one-time-code' : 'off'}
      autoCapitalize={kind === 'app' ? undefined : 'characters'}
      spellCheck={false}
      maxLength={40}
      required
      error={error}
      {...field}
    />
  );
}
