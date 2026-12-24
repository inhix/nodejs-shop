'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { enterCode } from './actions';
import { CodeField } from './code-field';
import { ProblemAlert } from './problem-alert';

interface CodeFormProps {
  /** A checked `?next=` path, sent back with the form; `null` for the overview. */
  next: string | null;
  kind: 'app' | 'recovery';
}

/** The code after the password. Posts to a server action: works without JavaScript too. */
export function CodeForm({ next, kind }: CodeFormProps) {
  const t = useTranslations('SecondFactor');
  const [refused, action, pending] = useActionState(enterCode, null);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {next !== null && <input type="hidden" name="next" value={next} />}
      <ProblemAlert refused={refused} />
      <CodeField
        kind={kind}
        label={t(`enter.${kind}.field`)}
        hint={t(`enter.${kind}.hint`)}
        refused={refused}
      />
      <Button type="submit" disabled={pending}>
        {pending ? t('checking') : t('enter.submit')}
      </Button>
    </form>
  );
}
