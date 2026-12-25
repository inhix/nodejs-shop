import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** The place of an action's result: always there, so a screen reader hears it when it appears. */
export const ANSWER = { 'aria-live': 'polite', 'data-answer': '', tabIndex: -1 } as const;

interface Focusable {
  focus(): void;
}

/** Just enough of an element, so the rule is tested without a browser. */
interface Area {
  querySelector(selector: string): unknown;
}

/**
 * To the first refused field, which reads out its error. Otherwise to the result, but only when
 * the focus was lost with the button that sent the form (`onNothing`): never away from where staff
 * already went on working.
 */
export function focusAnswer(area: Area | null, onNothing: boolean): void {
  const refused = area?.querySelector('[aria-invalid="true"]');
  const target = refused ?? (onNothing ? area?.querySelector('[data-answer]') : undefined);
  (target as Focusable | null | undefined)?.focus();
}

/** For the `ref` around some forms and their `ANSWER`: takes the focus there after each answer. */
export function useAnswerFocus<T extends HTMLElement>(
  state: object,
  pending: boolean,
): RefObject<T | null> {
  const area = useRef<T>(null);
  const seen = useRef(state);
  useEffect(() => {
    if (pending || seen.current === state) return;
    seen.current = state;
    const { activeElement, body } = document;
    focusAnswer(area.current, activeElement === null || activeElement === body);
  }, [state, pending]);
  return area;
}
