import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import type { FormState } from './product-form-state';

interface FormResultProps {
  state: FormState<string>;
  /** More to say about a refusal. */
  children?: ReactNode;
}

/** What the last try to save came to. Always there, so a screen reader hears it appear. */
export function FormResult({ state, children }: FormResultProps) {
  const t = useTranslations('ProductForm');
  const { saved, errors, problem } = state;
  return (
    <div aria-live="polite" className="empty:hidden">
      {saved === true && (
        <Alert role="note">
          <AlertDescription>{t('saved')}</AlertDescription>
        </Alert>
      )}
      {(errors !== undefined || problem !== undefined) && (
        <Alert role="note" variant="destructive">
          <AlertDescription>
            {problem === undefined ? t('invalid') : t(`problems.${problem}`)}
            {children}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
