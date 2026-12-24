'use client';

import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { isFieldProblem } from './problem';
import type { Refused } from './problem';

/** A problem that is not about what was typed. Always there, so screen readers hear it appear. */
export function ProblemAlert({ refused }: { refused: Refused | null }) {
  const message = useProblemMessage(refused, 'form');
  return (
    <div aria-live="polite">
      {message !== undefined && (
        <Alert variant="destructive" role="note">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** The problem in words, when it belongs at the field or above the form. */
export function useProblemMessage(
  refused: Refused | null,
  place: 'field' | 'form',
): string | undefined {
  const t = useTranslations('SecondFactor.problems');
  if (refused === null || isFieldProblem(refused.problem) !== (place === 'field')) {
    return undefined;
  }
  return t(refused.problem, { minutes: refused.minutes ?? 1 });
}
