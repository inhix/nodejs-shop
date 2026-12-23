'use client';

import Form from 'next/form';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect, useOptimistic, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import type { CatalogQuery } from './catalog-params';

const noSubscription = () => () => undefined;

/** `true` once hydrated: the server and the first client render say `false`. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

/**
 * The filters form, applied as the customer changes it (owner, #381): a tick (or "in stock")
 * applies at once, a price on Enter or when its field is left. It navigates on the client
 * without scrolling, inside a transition, so the page keeps showing the current results, dimmed
 * through `data-pending` (`group-has-data-pending:` on the catalog), until the new ones arrive.
 * Each change is a history entry, so Back undoes it, and the URL stays shareable.
 *
 * Without JavaScript it is the plain GET form it was: "Застосувати" submits it. With JavaScript
 * that button is hidden (`data-live`). The fields stay uncontrolled, so focus and typing are never
 * disturbed; when the URL changes another way (a chip, "Скинути", Back), `state` brings them in
 * line with it.
 */
export function LiveFiltersForm({
  action,
  state,
  className,
  children,
}: {
  /** The listing's localized path. */
  action: string;
  /** The URL's filters, as the fields should show them. */
  state: CatalogQuery;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const live = useHydrated();
  const [pending, setPending] = useOptimistic(false);
  const dirty = useRef(false);

  // Fields follow the URL when it changed without them (a removed chip, a reset, Back).
  const stateKey = JSON.stringify(state);
  useEffect(() => {
    const current = JSON.parse(stateKey) as CatalogQuery;
    const values = (name: string) => {
      const value = current[name];
      return value === undefined ? [] : Array.isArray(value) ? value : [value];
    };
    for (const input of form.current?.querySelectorAll('input') ?? []) {
      if (input.type === 'checkbox') input.checked = values(input.name).includes(input.value);
      else if (input.type !== 'hidden' && input !== document.activeElement) {
        input.value = values(input.name)[0] ?? '';
      }
    }
    dirty.current = false;
  }, [stateKey]);

  function apply() {
    const element = form.current;
    if (element === null) return;
    const params = new URLSearchParams();
    for (const [name, value] of new FormData(element)) {
      // An empty field is "not set": leave it out of the URL, as the page reads it.
      if (typeof value === 'string' && value.trim() !== '') params.append(name, value);
    }
    const query = params.toString();
    dirty.current = false;
    // The navigation joins this transition, so `pending` lasts until the new page is rendered.
    startTransition(() => {
      setPending(true);
      router.push(query === '' ? action : `${action}?${query}`, { scroll: false });
    });
  }

  return (
    <Form
      ref={form}
      action={action}
      data-live={live ? '' : undefined}
      data-pending={pending ? '' : undefined}
      className={className}
      onChange={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.type === 'checkbox') apply();
        else dirty.current = true;
      }}
      onBlur={(event) => {
        if (dirty.current && event.target instanceof HTMLInputElement) apply();
      }}
      onSubmit={(event) => {
        if (!live) return;
        event.preventDefault();
        apply();
      }}
    >
      {children}
    </Form>
  );
}
