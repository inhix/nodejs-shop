'use client';

import type { AdminVariant } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { FormResult } from './form-result';
import { deleteVariant } from './variant-actions';

/** The question before a variant is deleted. When it is, its row goes with this form. */
export function VariantDelete({ variant }: { variant: AdminVariant }) {
  const t = useTranslations('VariantForm');
  const [{ problem }, run, pending] = useActionState(deleteVariant, {});
  return (
    <form action={run} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={variant.id} />
      <input type="hidden" name="version" value={variant.version} />
      <p>{t('deleteQuestion', { sku: variant.sku })}</p>
      <FormResult
        state={{}}
        problem={problem === undefined ? undefined : t(`problems.${problem}`)}
      />
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('working') : t('deleteConfirm')}
      </Button>
    </form>
  );
}
