'use client';

import type { AdminCategoryListItem } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { deleteCategory } from './category-form-actions';

interface CategoryDeleteProps {
  category: AdminCategoryListItem;
  /** How many subcategories it has. */
  subcategories: number;
}

/** Deletes an empty category after a question; says what is in the way of any other. */
export function CategoryDelete({ category, subcategories }: CategoryDeleteProps) {
  const t = useTranslations('CategoryForm');
  const [{ problem }, run, pending] = useActionState(deleteCategory, {});
  const empty = category.productCount === 0 && subcategories === 0;
  return (
    <section aria-label={t('delete.button')} className="flex max-w-xl flex-col gap-3 border-t pt-6">
      <div aria-live="polite" className="empty:hidden">
        {problem !== undefined && (
          <Alert role="note" variant="destructive">
            <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
          </Alert>
        )}
      </div>
      {empty ? (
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
            <input type="hidden" name="id" value={category.id} />
            <input type="hidden" name="version" value={category.version} />
            <p className="text-sm">{t('delete.question', { slug: category.slug })}</p>
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('delete.confirm')}
            </Button>
          </form>
        </details>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('delete.notEmpty', {
            products: String(category.productCount),
            children: String(subcategories),
          })}
        </p>
      )}
    </section>
  );
}
