import { keepingTyped as whenLost } from '@shop/next-session/lost-answer';

import type { AuthFormState } from './form-actions';

type FormAction = (previous: AuthFormState, form: FormData) => Promise<AuthFormState>;

/**
 * A server action for `useActionState` that refills these fields when its answer is lost, in place of
 * the error page. On the server the action stays as it is: only so does the form in the page's HTML
 * lead to it, and work without scripts.
 */
export function keepingTyped(action: FormAction, fields: readonly string[]): FormAction {
  if (typeof window === 'undefined') return action;
  return whenLost(action, (form) => ({
    at: Date.now(),
    formError: 'connection_lost',
    values: Object.fromEntries(
      fields.map((name) => {
        const value = form.get(name);
        return [name, typeof value === 'string' ? value : ''];
      }),
    ),
  }));
}
