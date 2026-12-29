'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { answerOr } from '@shop/next-session/lost-answer';
import { ProblemAlert } from './problem-alert';
import type { Refused, SecondFactorProblem } from './problem';

/** One step of the security page. Its heading takes the focus, so the change is announced. */
export function Step({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section className="flex flex-col gap-4">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
        {title}
      </h2>
      {children}
    </section>
  );
}

interface StepFormProps<T> {
  /** The server action. What it returns stays in memory here, gone with a reload. */
  send: (form: FormData) => Promise<T | Refused>;
  /** What to say when no answer came back from it. */
  lost: SecondFactorProblem;
  onDone: (result: T) => void;
  onCancel: () => void;
  submit: string;
  children: (refused: Refused | null) => ReactNode;
}

/** A step's form: moves on when the action succeeds, shows why when it does not. */
export function StepForm<T extends object>(props: StepFormProps<T>) {
  const { send, lost, onDone, onCancel, submit, children } = props;
  const t = useTranslations('SecondFactor');
  const [refused, action, pending] = useActionState(
    async (_previous: Refused | null, form: FormData): Promise<Refused | null> => {
      const result = await answerOr<T | Refused>(
        () => send(form),
        () => ({ problem: lost }),
      );
      if ('problem' in result) return result;
      onDone(result);
      return null;
    },
    null,
  );
  return (
    <form action={action} className="flex max-w-sm flex-col gap-4" noValidate>
      <ProblemAlert refused={refused} />
      {children(refused)}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-10 px-4" disabled={pending}>
          {pending ? t('checking') : submit}
        </Button>
        <Button type="button" variant="outline" className="h-10 px-4" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
