'use client';

import type { AdminDiscountCode } from '@shop/contracts';
import { Button, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { FormResult } from '../products/form-result';
import { deleteDiscount } from './discount-actions';

/** Deletes a code nobody has used, after a question; a used one is only turned off (#487). */
export function DiscountDelete({ code }: { code: AdminDiscountCode }) {
  const t = useTranslations('DiscountForm');
  const [{ problem }, run, pending] = useActionState(deleteDiscount, {});
  return (
    <section aria-label={t('delete.button')} className="flex max-w-xl flex-col gap-3 border-t pt-6">
      <FormResult
        state={{}}
        problem={
          problem === undefined
            ? undefined
            : t(problem === 'stale_version' ? 'delete.stale' : `problems.${problem}`)
        }
      />
      {code.redemptionCount > 0 ? (
        <p className="text-sm text-muted-foreground">{t('delete.used')}</p>
      ) : (
        <details>
          <summary
            className={buttonVariants({
              variant: 'outline',
              className: 'h-10 cursor-pointer list-none px-4 [&::-webkit-details-marker]:hidden',
            })}
          >
            {t('delete.button')}
          </summary>
          <form action={run} className="mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4">
            <input type="hidden" name="id" value={code.id} />
            <input type="hidden" name="version" value={code.version} />
            <p className="text-sm">{t('delete.question', { code: code.code })}</p>
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('delete.confirm')}
            </Button>
          </form>
        </details>
      )}
    </section>
  );
}
