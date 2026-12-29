import { useMemo } from 'react';

import { useSeen } from '../staff/use-seen';

/**
 * A setting as the page opened with it, or as this form last saved it. Saving another form on the page
 * loads the setting again, perhaps with a colleague's change: that must not take the place of what is
 * typed here, nor be saved over without a word.
 */
export function useLastSaved<T>(
  loaded: T,
  state: { readonly result?: string },
  pending: boolean,
): T {
  const answer = useMemo(() => ({ saved: state.result === 'done' }), [state]);
  return useSeen(loaded, answer, pending);
}
