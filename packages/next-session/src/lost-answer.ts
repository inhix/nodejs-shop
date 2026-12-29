import { unstable_rethrow } from 'next/navigation.js';

/**
 * What `ask` answers, or `lost` when no answer came: the connection to this app broke, or it was
 * updated meanwhile. Otherwise the error page takes the form's place, with what was typed (#477
 * V2). Does not load the page again: without a connection, that would lose the text too.
 */
export async function answerOr<T>(ask: () => Promise<T>, lost: () => T): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    // A redirect after a success arrives as an error too.
    unstable_rethrow(error);
    return lost();
  }
}

/** A server action for `useActionState` that refills its form when the answer is lost. */
export function keepingTyped<State>(
  action: (previous: State, form: FormData) => Promise<State>,
  lost: (form: FormData) => State,
): (previous: State, form: FormData) => Promise<State> {
  return (previous, form) =>
    answerOr(
      () => action(previous, form),
      () => lost(form),
    );
}
