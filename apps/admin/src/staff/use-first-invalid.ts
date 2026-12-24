import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

interface Refusable {
  readonly errors?: object;
}

/** For a form's `ref`: goes to its first field to correct, once the fields are open again. */
export function useFirstInvalid(
  state: Refusable,
  pending: boolean,
): RefObject<HTMLFormElement | null> {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (pending || state.errors === undefined) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state, pending]);
  return form;
}
