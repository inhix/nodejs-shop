import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

interface FormResultProps {
  state: { readonly saved?: boolean; readonly errors?: object };
  /** Why the shop refused, in words. */
  problem: string | undefined;
  /** More to say about a refusal. */
  children?: ReactNode;
}

/** What the last try to save came to. Always there, so a screen reader hears it appear. */
export function FormResult({ state, problem, children }: FormResultProps) {
  const t = useTranslations('ProductForm');
  const { saved, errors } = state;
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
            {problem ?? t('invalid')}
            {children}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
