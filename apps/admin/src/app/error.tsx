'use client';

import { UnexpectedError } from '../staff/unexpected-error';

/** The pages without the staff frame (sign-in, second factor), and an error in the frame itself. */
export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16">
      <UnexpectedError retry={retry} />
    </main>
  );
}
