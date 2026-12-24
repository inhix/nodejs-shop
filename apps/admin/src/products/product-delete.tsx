'use client';

import type { AdminProduct } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { deleteProduct } from './product-form-actions';

/** Deletes a product after a question that offers the archive instead (#455). */
export function ProductDelete({ product }: { product: AdminProduct }) {
  const t = useTranslations('ProductForm');
  const [{ problem }, run, pending] = useActionState(deleteProduct, {});
  return (
    <section aria-label={t('delete.button')} className="flex max-w-xl flex-col gap-3 border-t pt-6">
      <div aria-live="polite" className="empty:hidden">
        {problem !== undefined && (
          <Alert role="note" variant="destructive">
            <AlertDescription>
              {t(problem === 'stale_version' ? 'delete.stale' : `problems.${problem}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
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
          <input type="hidden" name="id" value={product.id} />
          <input type="hidden" name="version" value={product.version} />
          <p className="text-sm">{t('delete.question')}</p>
          <p className="text-sm">{t('delete.archive')}</p>
          <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
            {pending ? t('working') : t('delete.confirm')}
          </Button>
        </form>
      </details>
    </section>
  );
}
