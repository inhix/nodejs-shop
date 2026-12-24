import { useState } from 'react';

/**
 * What the form's user has seen of something others change too, such as a version: as it was when
 * the page opened, or after this form's own last answer. Another form on the page may load the page
 * again meanwhile; taking the newer version from that would save over a colleague's change without
 * a word (#465).
 */
export function useSeen<T>(current: T, state: unknown, pending: boolean): T {
  const [seen, setSeen] = useState({ value: current, state });
  if (!pending && seen.state !== state) {
    setSeen({ value: current, state });
    return current;
  }
  return seen.value;
}
