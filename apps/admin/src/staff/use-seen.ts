import { useState } from 'react';

/** The parts of a form's answer that matter here. */
interface Answer {
  readonly saved?: boolean;
  readonly problem?: string;
}

/**
 * What the form's user has seen of something others change too, such as a version: as it was when
 * the page opened, or when this form last saved, or said that somebody else had changed it. Another
 * form on the page may load the page again meanwhile; taking the newer version from that would save
 * over a colleague's change without a word (#465).
 */
export function useSeen<T>(current: T, state: Answer, pending: boolean): T {
  const [seen, setSeen] = useState({ value: current, state });
  if (!pending && seen.state !== state) {
    const value = showsCurrent(state) ? current : seen.value;
    setSeen({ value, state });
    return value;
  }
  return seen.value;
}

/**
 * Whether the user knows what is saved now. Not after a mistake in a field, any other refusal or a
 * lost answer: those say nothing about a colleague's change (#577).
 */
export function showsCurrent({ saved, problem }: Answer): boolean {
  return saved === true || problem === 'stale_version' || problem === 'stock_changed';
}
