'use client';

import type { EditedPage } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { keepingTyped } from '@shop/next-session/lost-answer';
import { restorePage } from './page-actions';
import type { RestoreState } from './page-form-state';

const send = keepingTyped<RestoreState>(restorePage, () => ({ problem: 'unavailable' }));

interface RestoreFormProps {
  page: EditedPage;
  /** What customers see now. */
  version: number;
  restore: number;
}

export function RestoreForm({ page, version, restore }: RestoreFormProps) {
  const t = useTranslations('Pages');
  const [state, run, pending] = useActionState(send, {});
  return (
    <form action={run} className="flex flex-col items-start gap-2">
      <div aria-live="polite" className="empty:hidden">
        {state.problem !== undefined && (
          <Alert role="note" variant="destructive">
            <AlertDescription>{t(`problems.${state.problem}`)}</AlertDescription>
          </Alert>
        )}
      </div>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="restore" value={restore} />
      <p className="text-sm text-muted-foreground">{t('history.about')}</p>
      <Button type="submit" variant="outline" className="h-10 px-4" disabled={pending}>
        {pending ? t('saving') : t('history.restore')}
      </Button>
    </form>
  );
}
